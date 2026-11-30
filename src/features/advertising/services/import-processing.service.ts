import { db } from "@/db";
import { AppError } from "@/lib/errors/AppError";
import { logger, logBusinessMutation } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { CacheService, CACHE_TAGS } from "@/lib/cache/cache.service";
import { createLeadSchema } from "@/features/leads/schemas/lead.schema";
import { IMPORT_BATCH_STATUS, IMPORT_PROCESSING_CONFIG } from "../constants";
import type { ColumnMappingConfig } from "../schemas/column-mapping.schema";
import type { AdvertisingPlatform, IntakeOptions, IntakeResult } from "../types";
import { applyColumnMappingToRow } from "./column-mapping.service";
import { ingestLead } from "./lead-intake.service";
import {
  claimStaleProcessingLease,
  finalizeBatchProcessing,
  findStaleProcessingBatches,
  getActionableImportRows,
  getBatchCampaignLookup,
  getImportBatchById,
  lockBatchForProcessing,
  markBatchFailed,
  markSkippedAndRejectedRows,
  renewWorkerLeaseAndUpdateProgress,
  resetRowsForRetry,
  updateImportRowOutcome,
  type ProgressMetadata,
} from "../repositories/import.repository";

export type IngestLeadFn = (
  rawPayload: Record<string, unknown>,
  options: IntakeOptions
) => Promise<IntakeResult>;

export interface ProcessBatchOptions {
  mode?: "initial" | "retry";
  rowIds?: string[];
  workerId?: string;
  ingestFn?: IngestLeadFn;
}

/**
 * In-process optimization set to prevent duplicate workers in the same Node.js process.
 * Authoritative concurrency protection is enforced at the database layer via CAS + fencing.
 */
const activeProcessingBatches = new Set<string>();

export function isBatchActivelyProcessing(batchId: string): boolean {
  return activeProcessingBatches.has(batchId);
}

function assertBatchManageOrOwner(
  batch: { createdById: string },
  userId: string,
  canManageAll: boolean,
  actionLabel: string
) {
  if (batch.createdById !== userId && !canManageAll) {
    throw new AppError(
      `You do not have permission to ${actionLabel} this import batch.`,
      403,
      "FORBIDDEN"
    );
  }
}

function resolveBatchPlatform(fileName: string): AdvertisingPlatform {
  return fileName.toLowerCase().endsWith(".csv") ? "csv" : "excel";
}

function parseRawObject(rawData: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawData);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseProgressMetadata(raw: string | null | undefined): Partial<ProgressMetadata> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Partial<ProgressMetadata>)
      : {};
  } catch {
    return {};
  }
}

function buildLeadRawPayload(
  mapped: ReturnType<typeof applyColumnMappingToRow>
): Record<string, unknown> {
  const hasEmail = Boolean(mapped.email && mapped.email.trim() !== "");
  const isEmailValid =
    !hasEmail || createLeadSchema.shape.email.safeParse(mapped.email).success;

  let notes = mapped.notes;
  if (hasEmail && !isEmailValid) {
    const emailNote = `[Imported invalid email omitted: "${mapped.email}"]`;
    notes = notes ? `${notes}\n${emailNote}` : emailNote;
  }

  return {
    name: mapped.name,
    phone: mapped.phone,
    email: isEmailValid ? mapped.email : undefined,
    company: mapped.company,
    requirements: mapped.requirements,
    notes,
    campaign_name: mapped.campaignName,
    source: mapped.source,
    external_lead_id: mapped.externalLeadId,
    priority: mapped.priority,
  };
}

/**
 * Confirms a staged, validated import batch and starts background chunked processing.
 * Idempotent: concurrent or repeated calls on processing/completed batches return 409.
 */
export async function confirmAndStartImport(
  batchId: string,
  userId: string,
  canManageAll: boolean
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchManageOrOwner(batch, userId, canManageAll, "confirm");

  if (!batch.columnMapping || !batch.validatedAt) {
    throw new AppError(
      "Import batch must be mapped and validated before confirmation.",
      400,
      "BATCH_NOT_VALIDATED"
    );
  }

  if (batch.status === IMPORT_BATCH_STATUS.PROCESSING) {
    throw new AppError(
      "Import processing is already in progress for this batch.",
      409,
      "IMPORT_ALREADY_IN_PROGRESS"
    );
  }

  if (batch.status === IMPORT_BATCH_STATUS.COMPLETED) {
    throw new AppError(
      "This import batch has already been completed.",
      409,
      "IMPORT_ALREADY_COMPLETED"
    );
  }

  if (batch.status !== IMPORT_BATCH_STATUS.STAGED) {
    throw new AppError(
      `Cannot confirm import batch in "${batch.status}" status.`,
      409,
      "INVALID_BATCH_STATE"
    );
  }

  const workerId = crypto.randomUUID();
  const nowMs = Date.now();
  const initialProgress: ProgressMetadata = {
    stage: "queued",
    mode: "initial",
    workerId,
    leaseExpiresAt: nowMs + IMPORT_PROCESSING_CONFIG.WORKER_LEASE_MS,
    currentChunk: 0,
    totalChunks: 0,
    processedRows: 0,
    totalProcessableRows: 0,
    importedCount: 0,
    duplicateCount: 0,
    failedCount: 0,
    retryableFailedCount: 0,
    startedAt: nowMs,
  };

  const locked = await lockBatchForProcessing(
    batchId,
    [IMPORT_BATCH_STATUS.STAGED],
    initialProgress
  );

  if (!locked) {
    throw new AppError(
      "Import batch is already locked or no longer in staged status.",
      409,
      "IMPORT_LOCK_CONFLICT"
    );
  }

  await recordAuditLog({
    userId,
    action: "advertising:import_confirmed",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      fileName: batch.fileName,
      totalRows: batch.totalRows,
      workerId,
    },
  }).catch(() => {});

  logBusinessMutation({
    action: "advertising:import_confirmed",
    entity: "ad_import_batches",
    entityId: batchId,
    actorId: userId,
    metadata: { fileName: batch.fileName, totalRows: batch.totalRows, workerId },
  });

  // Launch background worker without blocking the 202 HTTP response
  setImmediate(() => {
    void runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId,
    }).catch((err) => {
      logger.error({ err, batchId, workerId }, "Unhandled error in background import worker");
    });
  });

  return {
    batchId: locked.id,
    status: locked.status,
  };
}

/**
 * Retries transient failed rows (`status = 'failed'` & `disposition IN ('import', 'flag')`)
 * for a completed or failed import batch.
 */
export async function retryFailedImportRows(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  rowIds?: string[],
  runInBackground: boolean = true
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchManageOrOwner(batch, userId, canManageAll, "retry");

  if (batch.status === IMPORT_BATCH_STATUS.PROCESSING) {
    throw new AppError(
      "Import processing is already in progress for this batch.",
      409,
      "IMPORT_ALREADY_IN_PROGRESS"
    );
  }

  if (
    batch.status !== IMPORT_BATCH_STATUS.COMPLETED &&
    batch.status !== IMPORT_BATCH_STATUS.FAILED
  ) {
    throw new AppError(
      `Cannot retry rows for a batch in "${batch.status}" status.`,
      409,
      "INVALID_BATCH_STATE"
    );
  }

  const retryCandidates = await getActionableImportRows(batchId, "retry", rowIds);
  if (retryCandidates.length === 0) {
    throw new AppError(
      "There are no retryable failed rows in this import batch.",
      400,
      "NO_RETRYABLE_ROWS"
    );
  }

  const workerId = crypto.randomUUID();
  const nowMs = Date.now();
  const initialProgress: ProgressMetadata = {
    stage: "queued",
    mode: "retry",
    workerId,
    leaseExpiresAt: nowMs + IMPORT_PROCESSING_CONFIG.WORKER_LEASE_MS,
    currentChunk: 0,
    totalChunks: Math.ceil(retryCandidates.length / IMPORT_PROCESSING_CONFIG.CHUNK_SIZE),
    processedRows: 0,
    totalProcessableRows: retryCandidates.length,
    importedCount: batch.importedCount,
    duplicateCount: batch.duplicateCount,
    failedCount: batch.failedCount,
    retryableFailedCount: retryCandidates.length,
    startedAt: nowMs,
  };

  const locked = await lockBatchForProcessing(
    batchId,
    [IMPORT_BATCH_STATUS.COMPLETED, IMPORT_BATCH_STATUS.FAILED],
    initialProgress
  );

  if (!locked) {
    throw new AppError(
      "Failed to acquire processing lock for retry.",
      409,
      "IMPORT_LOCK_CONFLICT"
    );
  }

  const candidateIds = retryCandidates.map((r) => r.id);
  await resetRowsForRetry(batchId, candidateIds);

  await recordAuditLog({
    userId,
    action: "advertising:import_retried",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      retriedCount: candidateIds.length,
      workerId,
    },
  }).catch(() => {});

  if (runInBackground) {
    setImmediate(() => {
      void runImportBatchProcessing(batchId, userId, {
        mode: "retry",
        rowIds: candidateIds,
        workerId,
      }).catch((err) => {
        logger.error({ err, batchId, workerId }, "Unhandled error in background retry worker");
      });
    });
  }

  return {
    batchId: locked.id,
    status: locked.status,
    retriedCount: candidateIds.length,
  };
}

/**
 * Checks whether a PROCESSING batch has an expired worker lease and atomically claims it
 * via CAS to resume unfinished rows after a server restart or worker crash.
 * Returns true if a recovery worker was launched by this call.
 */
export async function ensureImportBatchProcessingResumed(
  batchId: string
): Promise<boolean> {
  if (activeProcessingBatches.has(batchId)) {
    return false;
  }

  const batch = await getImportBatchById(batchId);
  if (!batch || batch.status !== IMPORT_BATCH_STATUS.PROCESSING) {
    return false;
  }

  const meta = parseProgressMetadata(batch.progressMetadata);
  const nowMs = Date.now();
  const updatedAtMs =
    batch.updatedAt instanceof Date
      ? batch.updatedAt.getTime()
      : Number(batch.updatedAt);

  const leaseExpired =
    typeof meta.leaseExpiresAt === "number"
      ? meta.leaseExpiresAt <= nowMs
      : nowMs - updatedAtMs >= IMPORT_PROCESSING_CONFIG.WORKER_LEASE_MS;

  if (!leaseExpired) {
    return false;
  }

  const newWorkerId = crypto.randomUUID();
  const nextProgress: ProgressMetadata = {
    stage: meta.stage || "processing_rows",
    mode: meta.mode ?? "initial",
    workerId: newWorkerId,
    leaseExpiresAt: nowMs + IMPORT_PROCESSING_CONFIG.WORKER_LEASE_MS,
    currentChunk: meta.currentChunk ?? 0,
    totalChunks: meta.totalChunks ?? 0,
    processedRows: meta.processedRows ?? 0,
    totalProcessableRows: meta.totalProcessableRows ?? 0,
    importedCount: meta.importedCount ?? batch.importedCount ?? 0,
    duplicateCount: meta.duplicateCount ?? batch.duplicateCount ?? 0,
    failedCount: meta.failedCount ?? batch.failedCount ?? 0,
    retryableFailedCount: meta.retryableFailedCount ?? 0,
    startedAt: meta.startedAt ?? nowMs,
  };

  const claimed = await claimStaleProcessingLease(
    batchId,
    batch.updatedAt instanceof Date ? batch.updatedAt : new Date(updatedAtMs),
    nextProgress
  );

  if (!claimed) {
    return false;
  }

  logger.info(
    { batchId, workerId: newWorkerId, previousWorkerId: meta.workerId },
    "Claimed stale import processing lease for recovery"
  );

  setImmediate(() => {
    void runImportBatchProcessing(batchId, batch.createdById, {
      mode: nextProgress.mode ?? "initial",
      workerId: newWorkerId,
    }).catch((err) => {
      logger.error(
        { err, batchId, workerId: newWorkerId },
        "Unhandled error in recovered background import worker"
      );
    });
  });

  return true;
}

/**
 * Scheduled recovery entry point for Hostinger cron / periodic health checks.
 * Scans a bounded set of stale PROCESSING batches and resumes any whose lease expired.
 */
export async function executeStaleImportRecovery(): Promise<{
  scanned: number;
  resumed: number;
}> {
  const staleBatches = await findStaleProcessingBatches(
    IMPORT_PROCESSING_CONFIG.STALE_RECOVERY_BATCH_LIMIT
  );

  let resumed = 0;
  for (const batch of staleBatches) {
    const didResume = await ensureImportBatchProcessingResumed(batch.id);
    if (didResume) {
      resumed++;
    }
  }

  return {
    scanned: staleBatches.length,
    resumed,
  };
}

/**
 * Executes chunked row processing for a locked PROCESSING batch.
 * Enforces worker lease ownership fencing and per-row atomic transactions.
 */
export async function runImportBatchProcessing(
  batchId: string,
  actorId: string,
  options: ProcessBatchOptions = {}
) {
  if (activeProcessingBatches.has(batchId)) {
    throw new AppError(
      "Batch is already actively processing in this worker process.",
      409,
      "IMPORT_ALREADY_IN_PROGRESS"
    );
  }

  activeProcessingBatches.add(batchId);
  const mode = options.mode ?? "initial";
  const ingest = options.ingestFn ?? ingestLead;
  let activeWorkerId = options.workerId;

  try {
    const batch = await getImportBatchById(batchId);
    if (!batch || !batch.columnMapping) {
      throw new AppError("Batch or column mapping not found.", 404, "BATCH_NOT_FOUND");
    }

    const meta = parseProgressMetadata(batch.progressMetadata);
    activeWorkerId = activeWorkerId ?? meta.workerId;
    if (!activeWorkerId) {
      throw new AppError("Missing worker lease identifier.", 409, "WORKER_LEASE_LOST");
    }

    const mappingConfig = JSON.parse(batch.columnMapping) as ColumnMappingConfig;
    const platform = resolveBatchPlatform(batch.fileName);
    const campaignLookup = await getBatchCampaignLookup();

    if (mode === "initial") {
      await markSkippedAndRejectedRows(batchId);
    }

    // For retry mode, resetRowsForRetry already moved target rows to "pending"
    const actionableRows = await getActionableImportRows(
      batchId,
      "initial",
      options.rowIds
    );
    const filteredRows =
      options.rowIds && options.rowIds.length > 0
        ? actionableRows.filter((r) => options.rowIds!.includes(r.id))
        : actionableRows;

    const totalProcessableRows = filteredRows.length;
    const chunkSize = IMPORT_PROCESSING_CONFIG.CHUNK_SIZE;
    const totalChunks = Math.max(1, Math.ceil(totalProcessableRows / chunkSize));

    let processedRows = 0;
    let runImported = 0;
    let runDuplicates = 0;
    let runFailed = 0;

    const initialRenewed = await renewWorkerLeaseAndUpdateProgress(
      batchId,
      activeWorkerId,
      {
        stage: "processing_rows",
        mode,
        currentChunk: 0,
        totalChunks,
        processedRows: 0,
        totalProcessableRows,
        importedCount: mode === "retry" ? batch.importedCount : 0,
        duplicateCount: mode === "retry" ? batch.duplicateCount : 0,
        failedCount: mode === "retry" ? batch.failedCount : 0,
        startedAt: meta.startedAt ?? Date.now(),
      }
    );

    if (!initialRenewed) {
      throw new AppError("Worker lost batch lease before starting.", 409, "WORKER_LEASE_LOST");
    }

    for (let i = 0; i < filteredRows.length; i += chunkSize) {
      const chunkIndex = Math.floor(i / chunkSize) + 1;
      const chunk = filteredRows.slice(i, i + chunkSize);

      for (const row of chunk) {
        let postCommit: (() => Promise<void>) | undefined;

        try {
          const rawObj = parseRawObject(row.rawData);
          const mapped = applyColumnMappingToRow(rawObj, mappingConfig);
          const payload = buildLeadRawPayload(mapped);

          const matchedCampaignId = mapped.campaignName
            ? campaignLookup.get(mapped.campaignName.trim().toLowerCase()) ?? null
            : null;

          const defaultSourceLabel = mapped.campaignName
            ? `${platform === "csv" ? "CSV" : "Excel"} Import: ${mapped.campaignName}`
            : `${platform === "csv" ? "CSV" : "Excel"} Import: ${batch.fileName}`;

          const txResult = await db.transaction(async (tx) => {
            const result = await ingest(payload, {
              platform,
              campaignId: matchedCampaignId,
              externalLeadId: mapped.externalLeadId,
              sourceLabel: mapped.source || defaultSourceLabel,
              creatorId: actorId,
              rawPayload: payload,
              tx,
              deferSideEffects: true,
              importRowId: row.id,
            });

            if (result.status === "processed" && result.crmLeadId) {
              await updateImportRowOutcome(
                row.id,
                {
                  status: "imported",
                  crmLeadId: result.crmLeadId,
                  errorMessage: null,
                },
                tx
              );
            } else if (result.status === "duplicate_detected") {
              await updateImportRowOutcome(
                row.id,
                {
                  status: "duplicate",
                  crmLeadId: null,
                  errorMessage:
                    row.disposition === "flag"
                      ? "Flagged as possible CRM duplicate; repeat inquiry logged."
                      : "Duplicate detected during import processing.",
                },
                tx
              );
            } else {
              await updateImportRowOutcome(
                row.id,
                {
                  status: "failed",
                  crmLeadId: null,
                  errorMessage: result.error || "Failed to create CRM lead.",
                },
                tx
              );
            }

            return result;
          });

          postCommit = txResult.postCommitEffects;

          if (txResult.status === "processed" && txResult.crmLeadId) {
            runImported++;
          } else if (txResult.status === "duplicate_detected") {
            runDuplicates++;
          } else {
            runFailed++;
          }
        } catch (rowErr: unknown) {
          const msg =
            rowErr instanceof Error ? rowErr.message : "Unexpected row processing error.";
          logger.warn({ err: rowErr, batchId, rowId: row.id }, "Import row processing failed");
          await updateImportRowOutcome(row.id, {
            status: "failed",
            crmLeadId: null,
            errorMessage: msg,
          });
          runFailed++;
        }

        // Execute non-transactional side effects strictly after commit, isolated from row outcome
        if (postCommit) {
          try {
            await postCommit();
          } catch (sideEffectErr) {
            logger.warn(
              { err: sideEffectErr, batchId, rowId: row.id },
              "Post-commit side effect failed without affecting committed row"
            );
          }
        }

        processedRows++;

        // Renew worker lease and verify ownership after each row
        const rowRenewed = await renewWorkerLeaseAndUpdateProgress(
          batchId,
          activeWorkerId,
          {
            stage: "processing_rows",
            mode,
            currentChunk: chunkIndex,
            totalChunks,
            processedRows,
            totalProcessableRows,
            importedCount: runImported,
            duplicateCount: runDuplicates,
            failedCount: runFailed,
          }
        );

        if (!rowRenewed) {
          throw new AppError(
            "Worker lost batch lease during row processing.",
            409,
            "WORKER_LEASE_LOST"
          );
        }
      }
    }

    const finalized = await finalizeBatchProcessing(batchId, activeWorkerId, mode);
    if (!finalized) {
      throw new AppError(
        "Worker lost batch lease before finalization.",
        409,
        "WORKER_LEASE_LOST"
      );
    }

    try {
      CacheService.invalidateTags([
        CACHE_TAGS.DASHBOARD_BUSINESS,
        CACHE_TAGS.LEAD_STAGES,
      ]);
    } catch (cacheErr) {
      logger.warn({ err: cacheErr, batchId }, "Post-finalization cache invalidation failed");
    }

    await recordAuditLog({
      userId: actorId,
      action: "advertising:import_completed",
      entityType: "ad_import_batch",
      entityId: batchId,
      newData: {
        mode,
        workerId: activeWorkerId,
        importedCount: finalized.importedCount,
        duplicateCount: finalized.duplicateCount,
        failedCount: finalized.failedCount,
        retryableFailedCount: finalized.retryableFailedCount,
      },
    }).catch(() => {});

    logBusinessMutation({
      action: "advertising:import_completed",
      entity: "ad_import_batches",
      entityId: batchId,
      actorId,
      metadata: {
        mode,
        workerId: activeWorkerId,
        importedCount: finalized.importedCount,
        duplicateCount: finalized.duplicateCount,
        failedCount: finalized.failedCount,
      },
    });

    return finalized;
  } catch (err: unknown) {
    if (err instanceof AppError && err.errorCode === "WORKER_LEASE_LOST") {
      logger.warn(
        { batchId, workerId: activeWorkerId, reason: err.message },
        "Fenced out stale import worker"
      );
      throw err;
    }

    const message =
      err instanceof Error ? err.message : "Import processing failed unexpectedly.";
    logger.error({ err, batchId, workerId: activeWorkerId }, "Import batch processing failed");
    await markBatchFailed(
      batchId,
      {
        message,
        code: "IMPORT_PROCESSING_FAILED",
      },
      activeWorkerId
    );
    throw err;
  } finally {
    activeProcessingBatches.delete(batchId);
  }
}
