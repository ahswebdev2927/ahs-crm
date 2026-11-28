import { AppError } from "@/lib/errors/AppError";
import { logger, logBusinessMutation } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { CacheService, CACHE_TAGS } from "@/lib/cache/cache.service";
import { IMPORT_BATCH_STATUS, IMPORT_PROCESSING_CONFIG } from "../constants";
import type { ColumnMappingConfig } from "../schemas/column-mapping.schema";
import type { AdvertisingPlatform, IntakeOptions, IntakeResult } from "../types";
import { applyColumnMappingToRow } from "./column-mapping.service";
import { ingestLead } from "./lead-intake.service";
import {
  getActionableImportRows,
  getBatchCampaignLookup,
  getImportBatchById,
  lockBatchForProcessing,
  markBatchFailed,
  markSkippedAndRejectedRows,
  resetRowsForRetry,
  updateBatchProgress,
  updateImportRowOutcome,
  finalizeBatchProcessing,
  type ProgressMetadata,
} from "../repositories/import.repository";

export type IngestLeadFn = (
  rawPayload: Record<string, unknown>,
  options: IntakeOptions
) => Promise<IntakeResult>;

export interface ProcessBatchOptions {
  mode?: "initial" | "retry";
  rowIds?: string[];
  ingestFn?: IngestLeadFn;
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

function buildLeadRawPayload(
  mapped: ReturnType<typeof applyColumnMappingToRow>
): Record<string, unknown> {
  return {
    name: mapped.name,
    phone: mapped.phone,
    email: mapped.email,
    company: mapped.company,
    requirements: mapped.requirements,
    notes: mapped.notes,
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

  const initialProgress: ProgressMetadata = {
    stage: "queued",
    mode: "initial",
    currentChunk: 0,
    totalChunks: 0,
    processedRows: 0,
    totalProcessableRows: 0,
    importedCount: 0,
    duplicateCount: 0,
    failedCount: 0,
    retryableFailedCount: 0,
    startedAt: Date.now(),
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
    },
  }).catch(() => {});

  logBusinessMutation({
    action: "advertising:import_confirmed",
    entity: "ad_import_batches",
    entityId: batchId,
    actorId: userId,
    metadata: { fileName: batch.fileName, totalRows: batch.totalRows },
  });

  // Launch background worker without blocking the 202 HTTP response
  setImmediate(() => {
    void runImportBatchProcessing(batchId, userId, { mode: "initial" }).catch(
      (err) => {
        logger.error({ err, batchId }, "Unhandled error in background import worker");
      }
    );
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
  rowIds?: string[]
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

  const initialProgress: ProgressMetadata = {
    stage: "queued",
    mode: "retry",
    currentChunk: 0,
    totalChunks: Math.ceil(retryCandidates.length / IMPORT_PROCESSING_CONFIG.CHUNK_SIZE),
    processedRows: 0,
    totalProcessableRows: retryCandidates.length,
    importedCount: batch.importedCount,
    duplicateCount: batch.duplicateCount,
    failedCount: batch.failedCount,
    retryableFailedCount: retryCandidates.length,
    startedAt: Date.now(),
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
    },
  }).catch(() => {});

  setImmediate(() => {
    void runImportBatchProcessing(batchId, userId, {
      mode: "retry",
      rowIds: candidateIds,
    }).catch((err) => {
      logger.error({ err, batchId }, "Unhandled error in background retry worker");
    });
  });

  return {
    batchId: locked.id,
    status: locked.status,
    retriedCount: candidateIds.length,
  };
}

/**
 * Executes chunked row processing for a locked PROCESSING batch.
 * Uses per-row boundaries so partial failures never roll back successful leads.
 */
export async function runImportBatchProcessing(
  batchId: string,
  actorId: string,
  options: ProcessBatchOptions = {}
) {
  const mode = options.mode ?? "initial";
  const ingest = options.ingestFn ?? ingestLead;

  try {
    const batch = await getImportBatchById(batchId);
    if (!batch || !batch.columnMapping) {
      throw new AppError("Batch or column mapping not found.", 404, "BATCH_NOT_FOUND");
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

    await updateBatchProgress(batchId, {
      stage: "processing_rows",
      mode,
      currentChunk: 0,
      totalChunks,
      processedRows: 0,
      totalProcessableRows,
      importedCount: mode === "retry" ? batch.importedCount : 0,
      duplicateCount: mode === "retry" ? batch.duplicateCount : 0,
      failedCount: mode === "retry" ? batch.failedCount : 0,
      startedAt: Date.now(),
    });

    for (let i = 0; i < filteredRows.length; i += chunkSize) {
      const chunkIndex = Math.floor(i / chunkSize) + 1;
      const chunk = filteredRows.slice(i, i + chunkSize);

      for (const row of chunk) {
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

          const result = await ingest(payload, {
            platform,
            campaignId: matchedCampaignId,
            externalLeadId: mapped.externalLeadId,
            sourceLabel: mapped.source || defaultSourceLabel,
            creatorId: actorId,
            rawPayload: payload,
          });

          if (result.status === "processed" && result.crmLeadId) {
            await updateImportRowOutcome(row.id, {
              status: "imported",
              crmLeadId: result.crmLeadId,
              errorMessage: null,
            });
            runImported++;
          } else if (result.status === "duplicate_detected") {
            await updateImportRowOutcome(row.id, {
              status: "duplicate",
              crmLeadId: null,
              errorMessage:
                row.disposition === "flag"
                  ? "Flagged as possible CRM duplicate; repeat inquiry logged."
                  : "Duplicate detected during import processing.",
            });
            runDuplicates++;
          } else {
            await updateImportRowOutcome(row.id, {
              status: "failed",
              crmLeadId: null,
              errorMessage: result.error || "Failed to create CRM lead.",
            });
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

        processedRows++;
      }

      await updateBatchProgress(batchId, {
        stage: "processing_rows",
        mode,
        currentChunk: chunkIndex,
        totalChunks,
        processedRows,
        totalProcessableRows,
        importedCount: runImported,
        duplicateCount: runDuplicates,
        failedCount: runFailed,
      });
    }

    const finalized = await finalizeBatchProcessing(batchId, mode);

    CacheService.invalidateTags([
      CACHE_TAGS.DASHBOARD_BUSINESS,
      CACHE_TAGS.LEAD_STAGES,
    ]);

    await recordAuditLog({
      userId: actorId,
      action: "advertising:import_completed",
      entityType: "ad_import_batch",
      entityId: batchId,
      newData: {
        mode,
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
        importedCount: finalized.importedCount,
        duplicateCount: finalized.duplicateCount,
        failedCount: finalized.failedCount,
      },
    });

    return finalized;
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Import processing failed unexpectedly.";
    logger.error({ err, batchId }, "Import batch processing failed");
    await markBatchFailed(batchId, {
      message,
      code: "IMPORT_PROCESSING_FAILED",
    });
    throw err;
  }
}
