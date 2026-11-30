import { db, type DbExecutor } from "@/db";
import { eq, and, desc, lt, asc, sql, inArray, isNull, notInArray, or } from "drizzle-orm";
import {
  adImportBatches,
  adImportRows,
  adCampaigns,
  adCampaignAssignments,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  FILE_UPLOAD_CONFIG,
  IMPORT_BATCH_STATUS,
  IMPORT_ROW_STATUS,
} from "../constants";
import { canonicalJsonStringify } from "../services/file-validator.service";
import type { FlatStagingRow } from "../services/file-parser.service";
import type { ColumnMappingConfig } from "../schemas/column-mapping.schema";
import type {
  ImportPreviewQuery,
  ImportRulesConfig,
  RowDisposition,
  RowValidationIssue,
  RowValidationStatus,
  ValidationSummary,
} from "../schemas/import-preview.schema";
import type {
  ImportBatchDetail,
  ImportHistoryItem,
  ImportRowInspectionFilter,
  ImportRowInspectionItem,
} from "../schemas/import-history.schema";
import type { ImportProcessingProgressMetadata } from "../schemas/import-processing.schema";
import type { AdvertisingPlatform } from "../types";
import {
  applyColumnMappingToRow,
  validateMappingAgainstHeaders,
} from "../services/column-mapping.service";
import { buildBatchDuplicateContext } from "../services/lead-deduplication.service";
import {
  extractDuplicateCandidates,
  validateImportBatchRows,
  type CampaignValidationLookup,
} from "../services/import-validation.service";
import {
  computeDispositionSummary,
  parseImportRules,
  resolveRowDisposition,
} from "../services/import-rules.service";

export interface CreateDraftBatchInput {
  id?: string;
  fileName: string;
  fileSize: number;
  userId: string;
}

export interface ProgressMetadata {
  stage: string;
  mode?: "initial" | "retry";
  workerId?: string;
  leaseExpiresAt?: number;
  currentChunk?: number;
  totalChunks?: number;
  stagedRows?: number;
  totalRows?: number;
  processedRows?: number;
  totalProcessableRows?: number;
  importedCount?: number;
  duplicateCount?: number;
  failedCount?: number;
  retryableFailedCount?: number;
  startedAt?: number;
  completedAt?: number;
  errorMessage?: string;
  errorCode?: string;
  failedAt?: number;
}

/**
 * Automatically purges abandoned DRAFT batches older than 24 hours for the given user.
 */
export async function cleanupStaleDraftBatches(userId: string): Promise<number> {
  const cutoffTime = new Date(Date.now() - FILE_UPLOAD_CONFIG.STALE_DRAFT_THRESHOLD_MS);

  const staleDrafts = await db
    .select({ id: adImportBatches.id })
    .from(adImportBatches)
    .where(
      and(
        eq(adImportBatches.createdById, userId),
        eq(adImportBatches.status, IMPORT_BATCH_STATUS.DRAFT),
        lt(adImportBatches.createdAt, cutoffTime)
      )
    );

  if (staleDrafts.length === 0) return 0;

  for (const draft of staleDrafts) {
    await db.delete(adImportBatches).where(eq(adImportBatches.id, draft.id));
  }

  return staleDrafts.length;
}

/**
 * Creates a preliminary import batch record in DRAFT status.
 */
export async function createDraftImportBatch(input: CreateDraftBatchInput) {
  const batchId = input.id || crypto.randomUUID();
  const now = new Date();

  const [batch] = await db
    .insert(adImportBatches)
    .values({
      id: batchId,
      fileName: input.fileName,
      fileSize: input.fileSize,
      totalRows: 0,
      status: IMPORT_BATCH_STATUS.DRAFT,
      progressMetadata: JSON.stringify({
        stage: "initialized",
        currentChunk: 0,
        totalChunks: 0,
        stagedRows: 0,
        totalRows: 0,
      } as ProgressMetadata),
      createdById: input.userId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return batch;
}

/**
 * Atomically verifies batch ownership and locks it into STAGING status.
 * Rejects concurrent upload requests against the same batch.
 */
export async function lockBatchForUpload(
  batchId: string,
  userId: string,
  actualSize: number,
  actualName: string
) {
  const existing = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!existing) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  if (existing.createdById !== userId) {
    throw new AppError("You do not have permission to upload to this import batch.", 403, "FORBIDDEN");
  }

  if (existing.status !== IMPORT_BATCH_STATUS.DRAFT) {
    throw new AppError(
      `Batch is not in DRAFT status (current status: ${existing.status}). An upload may already be in progress.`,
      409,
      "BATCH_ALREADY_STAGING"
    );
  }

  const now = new Date();
  const [updated] = await db
    .update(adImportBatches)
    .set({
      fileName: actualName,
      fileSize: actualSize,
      status: IMPORT_BATCH_STATUS.STAGING,
      progressMetadata: JSON.stringify({
        stage: "validating",
        currentChunk: 0,
        totalChunks: 0,
        stagedRows: 0,
        totalRows: 0,
      } as ProgressMetadata),
      updatedAt: now,
    })
    .where(and(eq(adImportBatches.id, batchId), eq(adImportBatches.status, IMPORT_BATCH_STATUS.DRAFT)))
    .returning();

  if (!updated) {
    throw new AppError("Failed to lock batch for upload. Another process may have modified it.", 409, "BATCH_LOCK_FAILED");
  }

  return updated;
}

/**
 * Updates progress metadata and timestamp on a batch.
 */
export async function updateBatchProgress(batchId: string, metadata: ProgressMetadata) {
  await db
    .update(adImportBatches)
    .set({
      progressMetadata: JSON.stringify(metadata),
      updatedAt: new Date(),
    })
    .where(eq(adImportBatches.id, batchId));
}

/**
 * Explicitly marks a batch as FAILED and captures diagnostic metadata.
 */
export async function markBatchFailed(
  batchId: string,
  error: { message: string; code?: string },
  workerId?: string
) {
  const conditions = [eq(adImportBatches.id, batchId)];
  if (workerId) {
    conditions.push(eq(adImportBatches.status, IMPORT_BATCH_STATUS.PROCESSING));
    conditions.push(
      sql`json_extract(${adImportBatches.progressMetadata}, '$.workerId') = ${workerId}`
    );
  }

  await db
    .update(adImportBatches)
    .set({
      status: IMPORT_BATCH_STATUS.FAILED,
      progressMetadata: JSON.stringify({
        stage: "failed",
        workerId,
        errorMessage: error.message,
        errorCode: error.code || "UNKNOWN_ERROR",
        failedAt: Date.now(),
      } as ProgressMetadata),
      updatedAt: new Date(),
    })
    .where(and(...conditions));
}

/**
 * Stages complete raw rows into ad_import_rows in at most 5 chunks with idempotency verification.
 */
export async function stageUnifiedRowsInChunks(
  batchId: string,
  flattenedRows: FlatStagingRow[],
  selectionMetadata?: { selectedSheet?: string; headerRowNumber?: number }
) {
  const totalRows = flattenedRows.length;
  const chunkSize = FILE_UPLOAD_CONFIG.MAX_ROWS_PER_CHUNK;
  const totalChunks = Math.min(FILE_UPLOAD_CONFIG.MAX_STAGING_CHUNKS, Math.ceil(totalRows / chunkSize));

  // Update total rows and selection metadata on batch
  await db
    .update(adImportBatches)
    .set({
      totalRows,
      ...(selectionMetadata?.selectedSheet !== undefined ? { selectedSheet: selectionMetadata.selectedSheet } : {}),
      ...(selectionMetadata?.headerRowNumber !== undefined ? { headerRowNumber: selectionMetadata.headerRowNumber } : {}),
      updatedAt: new Date(),
    })
    .where(eq(adImportBatches.id, batchId));

  let stagedRows = 0;

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const startIdx = chunkIndex * chunkSize;
    const endIdx = Math.min(startIdx + chunkSize, totalRows);
    const chunk = flattenedRows.slice(startIdx, endIdx);

    // Update progress: saving chunk
    await updateBatchProgress(batchId, {
      stage: `Saving rows (Chunk ${chunkIndex + 1}/${totalChunks})`,
      currentChunk: chunkIndex + 1,
      totalChunks,
      stagedRows,
      totalRows,
    });

    // Transactionally persist chunk
    await db.transaction(async (tx) => {
      for (const row of chunk) {
        const rawDataJson = JSON.stringify(row.rawData);
        const rowId = crypto.randomUUID();

        // Check if existing record is already staged
        const existingRow = await tx
          .select()
          .from(adImportRows)
          .where(
            and(
              eq(adImportRows.batchId, batchId),
              eq(adImportRows.sheetName, row.sheetName),
              eq(adImportRows.rowNumber, row.rowNumber)
            )
          )
          .get();

        if (existingRow) {
          // Idempotency check: deterministic equality comparison
          const existingCanonical = canonicalJsonStringify(JSON.parse(existingRow.rawData));
          const incomingCanonical = canonicalJsonStringify(row.rawData);

          if (existingCanonical !== incomingCanonical) {
            throw new AppError(
              `Staging conflict: Data mismatch on sheet "${row.sheetName}" row ${row.rowNumber}.`,
              409,
              "STAGING_DATA_MISMATCH"
            );
          }
          // Identical row already staged safely: do nothing
          continue;
        }

        // Insert new staged row
        await tx.insert(adImportRows).values({
          id: rowId,
          batchId,
          sheetName: row.sheetName,
          rowNumber: row.rowNumber,
          rawData: rawDataJson,
          status: "staged",
          createdAt: new Date(),
        });
      }
    });

    stagedRows += chunk.length;

    await updateBatchProgress(batchId, {
      stage: `Saved rows (Chunk ${chunkIndex + 1}/${totalChunks})`,
      currentChunk: chunkIndex + 1,
      totalChunks,
      stagedRows,
      totalRows,
    });
  }

  // Mark batch as STAGED
  const now = new Date();
  const [stagedBatch] = await db
    .update(adImportBatches)
    .set({
      status: IMPORT_BATCH_STATUS.STAGED,
      totalRows: stagedRows,
      progressMetadata: JSON.stringify({
        stage: "completed",
        currentChunk: totalChunks,
        totalChunks,
        stagedRows,
        totalRows,
      } as ProgressMetadata),
      updatedAt: now,
    })
    .where(eq(adImportBatches.id, batchId))
    .returning();

  return stagedBatch;
}

/**
 * Checks for active session to handle refresh recovery.
 */
export async function getActiveImportSession(userId: string) {
  const latestBatch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.createdById, userId))
    .orderBy(desc(adImportBatches.createdAt))
    .limit(1)
    .get();

  if (!latestBatch) return null;

  const now = Date.now();
  const updatedAtMs = latestBatch.updatedAt instanceof Date ? latestBatch.updatedAt.getTime() : Number(latestBatch.updatedAt);

  // 1. Resumable STAGED or PROCESSING batch
  if (
    latestBatch.status === IMPORT_BATCH_STATUS.STAGED ||
    latestBatch.status === IMPORT_BATCH_STATUS.PROCESSING
  ) {
    return {
      canResume: true,
      requiresReupload: false,
      batch: latestBatch,
    };
  }

  // 2. Interrupted STAGING batch (stale > 5 mins) or FAILED batch
  if (
    (latestBatch.status === IMPORT_BATCH_STATUS.STAGING && now - updatedAtMs > FILE_UPLOAD_CONFIG.STALE_STAGING_THRESHOLD_MS) ||
    latestBatch.status === IMPORT_BATCH_STATUS.FAILED
  ) {
    return {
      canResume: false,
      requiresReupload: true,
      batch: latestBatch,
    };
  }

  return null;
}

/**
 * Cancels a batch and records an audit log while preserving batch metadata.
 */
export async function cancelImportBatch(batchId: string, userId: string) {
  const batch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  if (batch.createdById !== userId) {
    throw new AppError("You do not have permission to cancel this import batch.", 403, "FORBIDDEN");
  }

  if (
    batch.status === IMPORT_BATCH_STATUS.PROCESSING ||
    batch.status === IMPORT_BATCH_STATUS.COMPLETED
  ) {
    throw new AppError(
      `Cannot cancel an import batch in "${batch.status}" status.`,
      409,
      "INVALID_BATCH_STATE"
    );
  }

  const [cancelled] = await db
    .update(adImportBatches)
    .set({
      status: IMPORT_BATCH_STATUS.CANCELLED,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(adImportBatches.id, batchId),
        notInArray(adImportBatches.status, [
          IMPORT_BATCH_STATUS.PROCESSING,
          IMPORT_BATCH_STATUS.COMPLETED,
        ])
      )
    )
    .returning();

  if (!cancelled) {
    throw new AppError(
      "Cannot cancel an import batch while it is processing or already completed.",
      409,
      "INVALID_BATCH_STATE"
    );
  }

  await recordAuditLog({
    userId,
    action: "advertising:import_cancelled",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      fileName: batch.fileName,
      totalRows: batch.totalRows,
      previousStatus: batch.status,
    },
  });

  return cancelled;
}

/**
 * Fetches batch by ID with creator details and progress.
 */
export async function getImportBatchById(batchId: string) {
  return await db
    .select({
      id: adImportBatches.id,
      fileName: adImportBatches.fileName,
      fileSize: adImportBatches.fileSize,
      selectedSheet: adImportBatches.selectedSheet,
      headerRowNumber: adImportBatches.headerRowNumber,
      columnMapping: adImportBatches.columnMapping,
      importRules: adImportBatches.importRules,
      validationSummary: adImportBatches.validationSummary,
      validatedAt: adImportBatches.validatedAt,
      totalRows: adImportBatches.totalRows,
      importedCount: adImportBatches.importedCount,
      duplicateCount: adImportBatches.duplicateCount,
      failedCount: adImportBatches.failedCount,
      status: adImportBatches.status,
      progressMetadata: adImportBatches.progressMetadata,
      createdById: adImportBatches.createdById,
      creatorName: users.name,
      creatorEmail: users.email,
      createdAt: adImportBatches.createdAt,
      updatedAt: adImportBatches.updatedAt,
    })
    .from(adImportBatches)
    .leftJoin(users, eq(adImportBatches.createdById, users.id))
    .where(eq(adImportBatches.id, batchId))
    .get();
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function deriveBatchOutcomeCounts(input: {
  status: string;
  failedCount: number;
  validationSummary: string | null;
  progressMetadata: string | null;
}): {
  invalidCount: number;
  runtimeFailedCount: number;
  retryableFailedCount: number;
  parsedValidationSummary: ValidationSummary | null;
  parsedProgress: ImportProcessingProgressMetadata | null;
} {
  const parsedValidationSummary = parseJsonSafe<ValidationSummary>(input.validationSummary);
  const parsedProgress = parseJsonSafe<ImportProcessingProgressMetadata>(input.progressMetadata);
  const invalidCount = parsedValidationSummary?.invalidCount ?? 0;
  const retryableFromProgress =
    typeof parsedProgress?.retryableFailedCount === "number"
      ? parsedProgress.retryableFailedCount
      : null;

  const isTerminal =
    input.status === IMPORT_BATCH_STATUS.COMPLETED ||
    input.status === IMPORT_BATCH_STATUS.FAILED;

  const runtimeFailedCount =
    retryableFromProgress !== null
      ? retryableFromProgress
      : isTerminal
        ? Math.max(0, input.failedCount - invalidCount)
        : 0;

  return {
    invalidCount,
    runtimeFailedCount,
    retryableFailedCount: retryableFromProgress ?? runtimeFailedCount,
    parsedValidationSummary,
    parsedProgress,
  };
}

export interface GetImportBatchesListOptions {
  userId: string;
  canManageAll: boolean;
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
}

/**
 * Fetches paginated batch history scoped by user visibility (own batches vs all for managers).
 */
export async function getImportBatchesList(options: GetImportBatchesListOptions) {
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(50, Math.max(1, options.limit ?? 15));
  const offset = (page - 1) * limit;

  const conditions = [];
  if (!options.canManageAll) {
    conditions.push(eq(adImportBatches.createdById, options.userId));
  }
  if (options.status) {
    conditions.push(eq(adImportBatches.status, options.status as typeof adImportBatches.$inferSelect.status));
  }
  if (options.search) {
    const pattern = `%${escapeLikePattern(options.search)}%`;
    conditions.push(sql`${adImportBatches.fileName} LIKE ${pattern} ESCAPE '\\'`);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [batchList, totalCountResult] = await Promise.all([
    db
      .select({
        id: adImportBatches.id,
        fileName: adImportBatches.fileName,
        fileSize: adImportBatches.fileSize,
        selectedSheet: adImportBatches.selectedSheet,
        totalRows: adImportBatches.totalRows,
        importedCount: adImportBatches.importedCount,
        duplicateCount: adImportBatches.duplicateCount,
        failedCount: adImportBatches.failedCount,
        validationSummary: adImportBatches.validationSummary,
        progressMetadata: adImportBatches.progressMetadata,
        status: adImportBatches.status,
        createdById: adImportBatches.createdById,
        creatorName: users.name,
        creatorEmail: users.email,
        createdAt: adImportBatches.createdAt,
        updatedAt: adImportBatches.updatedAt,
      })
      .from(adImportBatches)
      .leftJoin(users, eq(adImportBatches.createdById, users.id))
      .where(whereClause)
      .orderBy(desc(adImportBatches.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(adImportBatches)
      .where(whereClause),
  ]);

  const total = Number(totalCountResult[0]?.count ?? 0);
  const batches: ImportHistoryItem[] = batchList.map((row) => {
    const counts = deriveBatchOutcomeCounts({
      status: row.status,
      failedCount: row.failedCount,
      validationSummary: row.validationSummary,
      progressMetadata: row.progressMetadata,
    });
    return {
      id: row.id,
      fileName: row.fileName,
      fileSize: row.fileSize,
      selectedSheet: row.selectedSheet,
      totalRows: row.totalRows,
      importedCount: row.importedCount,
      duplicateCount: row.duplicateCount,
      invalidCount: counts.invalidCount,
      runtimeFailedCount: counts.runtimeFailedCount,
      failedCount: row.failedCount,
      status: row.status,
      createdById: row.createdById,
      creatorName: row.creatorName,
      creatorEmail: row.creatorEmail,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });

  return {
    batches,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/**
 * Fetches full details for a single import batch with RBAC ownership verification.
 */
export async function getImportBatchDetail(
  batchId: string,
  userId: string,
  canManageAll: boolean
): Promise<ImportBatchDetail> {
  const [row] = await db
    .select({
      id: adImportBatches.id,
      fileName: adImportBatches.fileName,
      fileSize: adImportBatches.fileSize,
      selectedSheet: adImportBatches.selectedSheet,
      headerRowNumber: adImportBatches.headerRowNumber,
      columnMapping: adImportBatches.columnMapping,
      importRules: adImportBatches.importRules,
      validationSummary: adImportBatches.validationSummary,
      validatedAt: adImportBatches.validatedAt,
      totalRows: adImportBatches.totalRows,
      importedCount: adImportBatches.importedCount,
      duplicateCount: adImportBatches.duplicateCount,
      failedCount: adImportBatches.failedCount,
      status: adImportBatches.status,
      progressMetadata: adImportBatches.progressMetadata,
      createdById: adImportBatches.createdById,
      creatorName: users.name,
      creatorEmail: users.email,
      createdAt: adImportBatches.createdAt,
      updatedAt: adImportBatches.updatedAt,
    })
    .from(adImportBatches)
    .leftJoin(users, eq(adImportBatches.createdById, users.id))
    .where(eq(adImportBatches.id, batchId))
    .limit(1);

  if (!row) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(row, userId, canManageAll, "inspect");

  const counts = deriveBatchOutcomeCounts({
    status: row.status,
    failedCount: row.failedCount,
    validationSummary: row.validationSummary,
    progressMetadata: row.progressMetadata,
  });

  return {
    id: row.id,
    fileName: row.fileName,
    fileSize: row.fileSize,
    selectedSheet: row.selectedSheet,
    headerRowNumber: row.headerRowNumber,
    columnMapping: parseJsonSafe<ColumnMappingConfig>(row.columnMapping),
    importRules: parseJsonSafe<ImportRulesConfig>(row.importRules),
    validationSummary: counts.parsedValidationSummary,
    progressMetadata: counts.parsedProgress,
    validatedAt: row.validatedAt,
    totalRows: row.totalRows,
    importedCount: row.importedCount,
    duplicateCount: row.duplicateCount,
    invalidCount: counts.invalidCount,
    runtimeFailedCount: counts.runtimeFailedCount,
    failedCount: row.failedCount,
    retryableFailedCount: counts.retryableFailedCount,
    status: row.status,
    createdById: row.createdById,
    creatorName: row.creatorName,
    creatorEmail: row.creatorEmail,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Fetches paginated, filterable row-level outcomes for an import batch.
 */
export async function getImportBatchRows(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  options: {
    page?: number;
    limit?: number;
    filter?: ImportRowInspectionFilter;
    search?: string;
  } = {}
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }
  assertBatchAccess(batch, userId, canManageAll, "inspect");

  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(100, Math.max(1, options.limit ?? 25));
  const offset = (page - 1) * limit;
  const filter = options.filter ?? "all";

  const conditions = [eq(adImportRows.batchId, batchId)];

  if (filter === "imported") {
    conditions.push(eq(adImportRows.status, IMPORT_ROW_STATUS.IMPORTED));
  } else if (filter === "duplicate") {
    conditions.push(eq(adImportRows.status, IMPORT_ROW_STATUS.DUPLICATE));
  } else if (filter === "invalid") {
    conditions.push(
      or(
        eq(adImportRows.validationStatus, "invalid"),
        eq(adImportRows.disposition, "reject")
      )!
    );
  } else if (filter === "failed") {
    conditions.push(
      and(
        eq(adImportRows.status, IMPORT_ROW_STATUS.FAILED),
        inArray(adImportRows.disposition, ["import", "flag"])
      )!
    );
  }

  if (options.search) {
    const pattern = `%${escapeLikePattern(options.search)}%`;
    conditions.push(
      or(
        sql`${adImportRows.rawData} LIKE ${pattern} ESCAPE '\\'`,
        sql`${adImportRows.errorMessage} LIKE ${pattern} ESCAPE '\\'`
      )!
    );
  }

  const whereClause = and(...conditions);

  const [rows, totalResult] = await Promise.all([
    db
      .select({
        id: adImportRows.id,
        sheetName: adImportRows.sheetName,
        rowNumber: adImportRows.rowNumber,
        rawData: adImportRows.rawData,
        status: adImportRows.status,
        validationStatus: adImportRows.validationStatus,
        disposition: adImportRows.disposition,
        validationErrors: adImportRows.validationErrors,
        errorMessage: adImportRows.errorMessage,
        crmLeadId: adImportRows.crmLeadId,
        createdAt: adImportRows.createdAt,
      })
      .from(adImportRows)
      .where(whereClause)
      .orderBy(asc(adImportRows.sheetName), asc(adImportRows.rowNumber))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(adImportRows)
      .where(whereClause),
  ]);

  const total = Number(totalResult[0]?.count ?? 0);
  const items: ImportRowInspectionItem[] = rows.map((row) => ({
    id: row.id,
    sheetName: row.sheetName,
    rowNumber: row.rowNumber,
    rawData: parseRawRowObject(row.rawData),
    status: row.status,
    validationStatus: row.validationStatus,
    disposition: row.disposition,
    validationErrors: parseJsonSafe<RowValidationIssue[]>(row.validationErrors) ?? [],
    errorMessage: row.errorMessage,
    crmLeadId: row.crmLeadId,
    createdAt: row.createdAt,
  }));

  return {
    rows: items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/**
 * Fetches all failed and invalid/rejected rows for downloadable CSV error reporting.
 */
export async function getImportBatchErrorRowsForExport(
  batchId: string,
  userId: string,
  canManageAll: boolean
): Promise<{
  fileName: string;
  rows: ImportRowInspectionItem[];
}> {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }
  assertBatchAccess(batch, userId, canManageAll, "export errors for");

  const rows = await db
    .select({
      id: adImportRows.id,
      sheetName: adImportRows.sheetName,
      rowNumber: adImportRows.rowNumber,
      rawData: adImportRows.rawData,
      status: adImportRows.status,
      validationStatus: adImportRows.validationStatus,
      disposition: adImportRows.disposition,
      validationErrors: adImportRows.validationErrors,
      errorMessage: adImportRows.errorMessage,
      crmLeadId: adImportRows.crmLeadId,
      createdAt: adImportRows.createdAt,
    })
    .from(adImportRows)
    .where(
      and(
        eq(adImportRows.batchId, batchId),
        or(
          eq(adImportRows.status, IMPORT_ROW_STATUS.FAILED),
          eq(adImportRows.validationStatus, "invalid"),
          eq(adImportRows.disposition, "reject")
        )!
      )
    )
    .orderBy(asc(adImportRows.sheetName), asc(adImportRows.rowNumber));

  return {
    fileName: batch.fileName,
    rows: rows.map((row) => ({
      id: row.id,
      sheetName: row.sheetName,
      rowNumber: row.rowNumber,
      rawData: parseRawRowObject(row.rawData),
      status: row.status,
      validationStatus: row.validationStatus,
      disposition: row.disposition,
      validationErrors: parseJsonSafe<RowValidationIssue[]>(row.validationErrors) ?? [],
      errorMessage: row.errorMessage,
      crmLeadId: row.crmLeadId,
      createdAt: row.createdAt,
    })),
  };
}

function assertBatchAccess(
  batch: { createdById: string },
  userId: string,
  canManageAll: boolean,
  actionLabel: string
) {
  if (batch.createdById !== userId && !canManageAll) {
    throw new AppError(`You do not have permission to ${actionLabel} this import batch.`, 403, "FORBIDDEN");
  }
}

function parseRawRowObject(rawData: string): Record<string, string> {
  try {
    const parsed = JSON.parse(rawData);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * Fetches batch metadata, detected headers, top-5 sample staged rows, and any saved column mapping.
 */
export async function getBatchMappingContext(
  batchId: string,
  userId: string,
  canManageAll: boolean = false
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "view");

  const sampleRecords = await db
    .select({
      rowNumber: adImportRows.rowNumber,
      sheetName: adImportRows.sheetName,
      rawData: adImportRows.rawData,
    })
    .from(adImportRows)
    .where(eq(adImportRows.batchId, batchId))
    .orderBy(asc(adImportRows.rowNumber))
    .limit(5);

  const sampleRows = sampleRecords.map((row) => ({
    rowNumber: row.rowNumber,
    sheetName: row.sheetName,
    data: parseRawRowObject(row.rawData),
  }));

  const headers = sampleRows.length > 0 ? Object.keys(sampleRows[0].data) : [];

  let savedMapping: ColumnMappingConfig | null = null;
  if (batch.columnMapping) {
    try {
      savedMapping = JSON.parse(batch.columnMapping) as ColumnMappingConfig;
    } catch {
      savedMapping = null;
    }
  }

  return {
    batch: {
      id: batch.id,
      fileName: batch.fileName,
      fileSize: batch.fileSize,
      selectedSheet: batch.selectedSheet,
      headerRowNumber: batch.headerRowNumber,
      totalRows: batch.totalRows,
      status: batch.status,
    },
    headers,
    sampleRows,
    savedMapping,
  };
}

/**
 * Validates and persists confirmed column mapping on a staged import batch.
 */
export async function saveBatchColumnMapping(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  config: ColumnMappingConfig
) {
  const batch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "configure");

  if (batch.status !== IMPORT_BATCH_STATUS.STAGED) {
    throw new AppError(
      `Column mapping can only be updated for staged batches (current status: ${batch.status}).`,
      409,
      "INVALID_BATCH_STATUS"
    );
  }

  const firstRow = await db
    .select({ rawData: adImportRows.rawData })
    .from(adImportRows)
    .where(eq(adImportRows.batchId, batchId))
    .orderBy(asc(adImportRows.rowNumber))
    .limit(1)
    .get();

  if (!firstRow) {
    throw new AppError("No staged rows found for this import batch.", 400, "EMPTY_STAGED_BATCH");
  }

  const batchHeaders = Object.keys(parseRawRowObject(firstRow.rawData));
  validateMappingAgainstHeaders(config, batchHeaders);

  const serialized = JSON.stringify(config);
  const now = new Date();
  const [updated] = await db.transaction(async (tx) => {
    const updatedBatch = await tx
      .update(adImportBatches)
      .set({
        columnMapping: serialized,
        validationSummary: null,
        validatedAt: null,
        updatedAt: now,
      })
      .where(eq(adImportBatches.id, batchId))
      .returning();

    // Invalidate previous row-level validation snapshot when mapping changes
    await tx
      .update(adImportRows)
      .set({
        validationStatus: null,
        disposition: null,
        validationErrors: null,
        validatedAt: null,
      })
      .where(eq(adImportRows.batchId, batchId));

    return updatedBatch;
  });

  await recordAuditLog({
    userId,
    action: "advertising:import_mapping_saved",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      fileName: batch.fileName,
      mappedColumnCount: Object.keys(config.mappings).length,
      mappings: config.mappings,
      defaults: config.defaults ?? null,
    },
  });

  return {
    batchId: updated.id,
    columnMapping: config,
    updatedAt: updated.updatedAt,
  };
}

function resolveBatchPlatform(fileName: string): AdvertisingPlatform {
  return fileName.toLowerCase().endsWith(".csv") ? "csv" : "excel";
}

function redactDuplicateIssues(
  issues: RowValidationIssue[],
  canViewLeads: boolean
): RowValidationIssue[] {
  if (canViewLeads) return issues;
  return issues.map((issue) => {
    if (issue.severity !== "duplicate" || !issue.metadata) return issue;
    return {
      ...issue,
      metadata: {
        ...issue.metadata,
        existingLeadId: null,
        existingLeadName: null,
      },
    };
  });
}

function parseIssuesJson(raw: string | null): RowValidationIssue[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RowValidationIssue[]) : [];
  } catch {
    return [];
  }
}

/**
 * Validates all staged rows of a batch against CRM rules, campaign/assignment references,
 * and deduplication indexes, persisting the validation snapshot in controlled chunks.
 */
export async function runAndPersistBatchValidation(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  force: boolean = false
): Promise<{
  batchId: string;
  validationSummary: ValidationSummary;
  importRules: ImportRulesConfig;
  cached: boolean;
}> {
  const batch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "validate");

  if (batch.status !== IMPORT_BATCH_STATUS.STAGED) {
    throw new AppError(
      `Validation is only supported for staged batches (current status: ${batch.status}).`,
      409,
      "INVALID_BATCH_STATUS"
    );
  }

  if (!batch.columnMapping) {
    throw new AppError(
      "Column mapping must be saved before running validation.",
      400,
      "MISSING_COLUMN_MAPPING"
    );
  }

  const importRules = parseImportRules(batch.importRules);

  if (!force && batch.validatedAt && batch.validationSummary) {
    try {
      const existingSummary = JSON.parse(batch.validationSummary) as ValidationSummary;
      if (existingSummary.dispositionSummary) {
        return {
          batchId: batch.id,
          validationSummary: existingSummary,
          importRules,
          cached: true,
        };
      }
    } catch {
      // Fall through and recompute if summary JSON was corrupted
    }
  }

  const mappingConfig = JSON.parse(batch.columnMapping) as ColumnMappingConfig;
  const stagedRecords = await db
    .select({
      id: adImportRows.id,
      rowNumber: adImportRows.rowNumber,
      sheetName: adImportRows.sheetName,
      rawData: adImportRows.rawData,
    })
    .from(adImportRows)
    .where(eq(adImportRows.batchId, batchId))
    .orderBy(asc(adImportRows.rowNumber));

  if (stagedRecords.length === 0) {
    throw new AppError("No staged rows found for this import batch.", 400, "EMPTY_STAGED_BATCH");
  }

  const stagedRows = stagedRecords.map((r) => ({
    id: r.id,
    rowNumber: r.rowNumber,
    sheetName: r.sheetName,
    rawData: parseRawRowObject(r.rawData),
  }));

  const platform = resolveBatchPlatform(batch.fileName);

  // Bulk-fetch campaigns & active assignment flags once per batch
  const [campaignsList, activeAssignmentsList] = await Promise.all([
    db.select({ id: adCampaigns.id, name: adCampaigns.name }).from(adCampaigns),
    db
      .select({ campaignId: adCampaignAssignments.campaignId })
      .from(adCampaignAssignments)
      .where(eq(adCampaignAssignments.isActive, true)),
  ]);

  const activeCampaignIds = new Set(
    activeAssignmentsList.map((a) => a.campaignId).filter((id): id is string => Boolean(id))
  );

  const campaignByLowerName = new Map<
    string,
    { id: string; name: string; hasActiveAssignment: boolean }
  >();
  for (const c of campaignsList) {
    const key = c.name.trim().toLowerCase();
    if (!campaignByLowerName.has(key)) {
      campaignByLowerName.set(key, {
        id: c.id,
        name: c.name,
        hasActiveAssignment: activeCampaignIds.has(c.id),
      });
    }
  }

  const campaignLookup: CampaignValidationLookup = {
    byLowerName: campaignByLowerName,
  };

  // Bulk-fetch duplicate lookup context once per batch
  const candidates = extractDuplicateCandidates(stagedRows, mappingConfig);
  const duplicateContext = await buildBatchDuplicateContext({
    platform,
    ...candidates,
  });

  const { results, summary } = validateImportBatchRows({
    rows: stagedRows,
    mappingConfig,
    platform,
    duplicateContext,
    campaignLookup,
    importRules,
  });

  const validatedAt = new Date(summary.validatedAt);
  const chunkSize = 200;

  for (let i = 0; i < results.length; i += chunkSize) {
    const chunk = results.slice(i, i + chunkSize);
    await db.transaction(async (tx) => {
      for (const item of chunk) {
        await tx
          .update(adImportRows)
          .set({
            validationStatus: item.validationStatus,
            disposition: item.disposition,
            validationErrors: item.issues.length > 0 ? JSON.stringify(item.issues) : null,
            validatedAt,
          })
          .where(eq(adImportRows.id, item.id));
      }
    });
  }

  await db
    .update(adImportBatches)
    .set({
      importRules: JSON.stringify(importRules),
      validationSummary: JSON.stringify(summary),
      validatedAt,
      updatedAt: new Date(),
    })
    .where(eq(adImportBatches.id, batchId));

  await recordAuditLog({
    userId,
    action: "advertising:import_validated",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      fileName: batch.fileName,
      ...summary,
      importRules,
    },
  });

  return {
    batchId,
    validationSummary: summary,
    importRules,
    cached: false,
  };
}

/**
 * Updates batch-level import rules and recalculates row dispositions and dispositionSummary
 * without re-running raw field/duplicate validation.
 */
export async function updateBatchImportRules(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  rulesInput: ImportRulesConfig
): Promise<{
  batchId: string;
  importRules: ImportRulesConfig;
  validationSummary: ValidationSummary;
}> {
  const batch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "validate");

  if (batch.status !== IMPORT_BATCH_STATUS.STAGED) {
    throw new AppError(
      `Import rules can only be updated for staged batches (current status: ${batch.status}).`,
      409,
      "INVALID_BATCH_STATUS"
    );
  }

  if (!batch.validationSummary) {
    throw new AppError(
      "Batch must be validated before configuring import rules.",
      400,
      "VALIDATION_REQUIRED"
    );
  }

  const existingSummary = JSON.parse(batch.validationSummary) as ValidationSummary;

  const stagedRows = await db
    .select({
      id: adImportRows.id,
      validationStatus: adImportRows.validationStatus,
      validationErrors: adImportRows.validationErrors,
    })
    .from(adImportRows)
    .where(eq(adImportRows.batchId, batchId));

  const rowUpdates: Array<{ id: string; disposition: RowDisposition }> = stagedRows.map((row) => ({
    id: row.id,
    disposition: resolveRowDisposition(
      row.validationStatus,
      parseIssuesJson(row.validationErrors),
      rulesInput
    ),
  }));

  const chunkSize = 200;
  for (let i = 0; i < rowUpdates.length; i += chunkSize) {
    const chunk = rowUpdates.slice(i, i + chunkSize);
    await db.transaction(async (tx) => {
      for (const item of chunk) {
        await tx
          .update(adImportRows)
          .set({ disposition: item.disposition })
          .where(eq(adImportRows.id, item.id));
      }
    });
  }

  const dispositionSummary = computeDispositionSummary(rowUpdates.map((u) => u.disposition));
  const updatedSummary: ValidationSummary = {
    ...existingSummary,
    dispositionSummary,
  };

  await db
    .update(adImportBatches)
    .set({
      importRules: JSON.stringify(rulesInput),
      validationSummary: JSON.stringify(updatedSummary),
      updatedAt: new Date(),
    })
    .where(eq(adImportBatches.id, batchId));

  await recordAuditLog({
    userId,
    action: "advertising:import_rules_updated",
    entityType: "ad_import_batch",
    entityId: batchId,
    newData: {
      fileName: batch.fileName,
      importRules: rulesInput,
      dispositionSummary,
    },
  });

  return {
    batchId,
    importRules: rulesInput,
    validationSummary: updatedSummary,
  };
}

/**
 * Allows a user to toggle an individual warning row (e.g. invalid email, priority, campaign)
 * between Allow ("import") and Reject ("reject"). Name & phone errors remain strictly rejected.
 */
export async function updateBatchRowDisposition(
  batchId: string,
  rowId: string,
  userId: string,
  canManageAll: boolean,
  action: "allow" | "reject"
): Promise<{
  batchId: string;
  rowId: string;
  disposition: RowDisposition;
  validationSummary: ValidationSummary;
}> {
  const batch = await db
    .select()
    .from(adImportBatches)
    .where(eq(adImportBatches.id, batchId))
    .get();

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "validate");

  if (batch.status !== IMPORT_BATCH_STATUS.STAGED) {
    throw new AppError(
      `Row actions can only be updated for staged batches (current status: ${batch.status}).`,
      409,
      "INVALID_BATCH_STATUS"
    );
  }

  if (!batch.validationSummary) {
    throw new AppError(
      "Batch must be validated before updating row actions.",
      400,
      "VALIDATION_REQUIRED"
    );
  }

  const row = await db
    .select({
      id: adImportRows.id,
      validationStatus: adImportRows.validationStatus,
    })
    .from(adImportRows)
    .where(and(eq(adImportRows.id, rowId), eq(adImportRows.batchId, batchId)))
    .get();

  if (!row) {
    throw new AppError("Import row not found.", 404, "ROW_NOT_FOUND");
  }

  if (row.validationStatus !== "warning") {
    throw new AppError(
      "Only rows with non-critical field warnings (email, priority, or campaign) can be toggled between Allow and Reject. Name and phone errors are strictly rejected.",
      400,
      "ROW_OVERRIDE_NOT_ALLOWED"
    );
  }

  const nextDisposition: RowDisposition = action === "allow" ? "import" : "reject";
  const existingSummary = JSON.parse(batch.validationSummary) as ValidationSummary;

  const updatedSummary = await db.transaction(async (tx) => {
    await tx
      .update(adImportRows)
      .set({ disposition: nextDisposition })
      .where(eq(adImportRows.id, rowId));

    const allDispositions = await tx
      .select({ disposition: adImportRows.disposition })
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batchId));

    const dispositionSummary = computeDispositionSummary(
      allDispositions.map((r) => r.disposition ?? "reject")
    );

    const nextSummary: ValidationSummary = {
      ...existingSummary,
      importableCount: dispositionSummary.willImport + dispositionSummary.willFlag,
      dispositionSummary,
    };

    await tx
      .update(adImportBatches)
      .set({
        validationSummary: JSON.stringify(nextSummary),
        updatedAt: new Date(),
      })
      .where(eq(adImportBatches.id, batchId));

    return nextSummary;
  });

  return {
    batchId,
    rowId,
    disposition: nextDisposition,
    validationSummary: updatedSummary,
  };
}

/**
 * Fetches server-paginated validation preview rows for a staged import batch.
 */
export async function getBatchPreviewPage(
  batchId: string,
  userId: string,
  canManageAll: boolean,
  canViewLeads: boolean,
  query: ImportPreviewQuery
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "view");

  if (!batch.columnMapping) {
    throw new AppError(
      "Column mapping has not been configured for this batch.",
      400,
      "MISSING_COLUMN_MAPPING"
    );
  }

  const mappingConfig = JSON.parse(batch.columnMapping) as ColumnMappingConfig;
  let validationSummary: ValidationSummary | null = null;
  if (batch.validationSummary) {
    try {
      validationSummary = JSON.parse(batch.validationSummary) as ValidationSummary;
    } catch {
      validationSummary = null;
    }
  }

  const conditions = [eq(adImportRows.batchId, batchId)];
  if (query.status !== "all") {
    conditions.push(eq(adImportRows.validationStatus, query.status));
  }
  if (query.disposition && query.disposition !== "all") {
    conditions.push(eq(adImportRows.disposition, query.disposition));
  }

  const searchLower = query.search.trim().toLowerCase();
  const offset = (query.page - 1) * query.limit;

  let matchedRows: Array<{
    id: string;
    rowNumber: number;
    sheetName: string;
    rawData: string;
    validationStatus: RowValidationStatus | null;
    disposition: RowDisposition | null;
    validationErrors: string | null;
  }> = [];
  let totalMatched = 0;

  if (!searchLower) {
    const [pageRows, countResult] = await Promise.all([
      db
        .select({
          id: adImportRows.id,
          rowNumber: adImportRows.rowNumber,
          sheetName: adImportRows.sheetName,
          rawData: adImportRows.rawData,
          validationStatus: adImportRows.validationStatus,
          disposition: adImportRows.disposition,
          validationErrors: adImportRows.validationErrors,
        })
        .from(adImportRows)
        .where(and(...conditions))
        .orderBy(asc(adImportRows.rowNumber))
        .limit(query.limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)` })
        .from(adImportRows)
        .where(and(...conditions))
        .get(),
    ]);
    matchedRows = pageRows;
    totalMatched = Number(countResult?.count ?? 0);
  } else {
    // Bounded to MAX_ROW_COUNT (1,100); filter mapped name/phone/email in memory for exactness
    const allFiltered = await db
      .select({
        id: adImportRows.id,
        rowNumber: adImportRows.rowNumber,
        sheetName: adImportRows.sheetName,
        rawData: adImportRows.rawData,
        validationStatus: adImportRows.validationStatus,
        disposition: adImportRows.disposition,
        validationErrors: adImportRows.validationErrors,
      })
      .from(adImportRows)
      .where(and(...conditions))
      .orderBy(asc(adImportRows.rowNumber));

    const matching = allFiltered.filter((row) => {
      const rawObj = parseRawRowObject(row.rawData);
      const mapped = applyColumnMappingToRow(rawObj, mappingConfig);
      return (
        mapped.name.toLowerCase().includes(searchLower) ||
        (mapped.phone && mapped.phone.toLowerCase().includes(searchLower)) ||
        (mapped.email && mapped.email.toLowerCase().includes(searchLower))
      );
    });

    totalMatched = matching.length;
    matchedRows = matching.slice(offset, offset + query.limit);
  }

  const importRules = parseImportRules(batch.importRules);

  const rows = matchedRows.map((row) => {
    const rawObj = parseRawRowObject(row.rawData);
    const mapped = applyColumnMappingToRow(rawObj, mappingConfig);
    const issues = redactDuplicateIssues(parseIssuesJson(row.validationErrors), canViewLeads);
    const disposition =
      row.disposition ??
      resolveRowDisposition(row.validationStatus, issues, importRules);

    return {
      id: row.id,
      rowNumber: row.rowNumber,
      sheetName: row.sheetName,
      validationStatus: row.validationStatus,
      disposition,
      mapped,
      issues,
    };
  });

  return {
    batch: {
      id: batch.id,
      fileName: batch.fileName,
      selectedSheet: batch.selectedSheet,
      totalRows: batch.totalRows,
      status: batch.status,
      validatedAt: batch.validatedAt,
    },
    importRules,
    validationSummary,
    rows,
    pagination: {
      page: query.page,
      limit: query.limit,
      total: totalMatched,
      totalPages: Math.max(1, Math.ceil(totalMatched / query.limit)),
    },
  };
}

/**
 * Fetches complete inspection details for a single staged import row.
 */
export async function getBatchRowInspection(
  batchId: string,
  rowId: string,
  userId: string,
  canManageAll: boolean,
  canViewLeads: boolean
) {
  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  assertBatchAccess(batch, userId, canManageAll, "view");

  const row = await db
    .select()
    .from(adImportRows)
    .where(and(eq(adImportRows.batchId, batchId), eq(adImportRows.id, rowId)))
    .get();

  if (!row) {
    throw new AppError("Import row not found.", 404, "IMPORT_ROW_NOT_FOUND");
  }

  const rawData = parseRawRowObject(row.rawData);
  const mappingConfig = batch.columnMapping
    ? (JSON.parse(batch.columnMapping) as ColumnMappingConfig)
    : null;
  const mapped = mappingConfig ? applyColumnMappingToRow(rawData, mappingConfig) : null;
  const issues = redactDuplicateIssues(parseIssuesJson(row.validationErrors), canViewLeads);

  const importRules = parseImportRules(batch.importRules);
  const disposition =
    row.disposition ??
    resolveRowDisposition(row.validationStatus, issues, importRules);

  return {
    id: row.id,
    batchId: row.batchId,
    rowNumber: row.rowNumber,
    sheetName: row.sheetName,
    validationStatus: row.validationStatus,
    disposition,
    validatedAt: row.validatedAt,
    rawData,
    mapped,
    issues,
  };
}


/**
 * Atomically transitions a batch into PROCESSING from one of the allowed source statuses.
 * Returns the updated batch row, or null if the conditional lock did not match.
 */
export type ImportBatchStatus =
  (typeof IMPORT_BATCH_STATUS)[keyof typeof IMPORT_BATCH_STATUS];

export async function lockBatchForProcessing(
  batchId: string,
  allowedFromStatuses: ImportBatchStatus[],
  initialProgress: ProgressMetadata
) {
  const [updated] = await db
    .update(adImportBatches)
    .set({
      status: IMPORT_BATCH_STATUS.PROCESSING,
      progressMetadata: JSON.stringify(initialProgress),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(adImportBatches.id, batchId),
        inArray(adImportBatches.status, allowedFromStatuses)
      )
    )
    .returning();

  return updated ?? null;
}

/**
 * Loads a lowercased campaign-name -> campaign-id lookup map for batch import processing.
 */
export async function getBatchCampaignLookup(): Promise<Map<string, string>> {
  const campaigns = await db
    .select({ id: adCampaigns.id, name: adCampaigns.name })
    .from(adCampaigns);

  const map = new Map<string, string>();
  for (const c of campaigns) {
    const key = c.name.trim().toLowerCase();
    if (key && !map.has(key)) {
      map.set(key, c.id);
    }
  }
  return map;
}

/**
 * Marks non-actionable staged rows (`skip` -> `duplicate`, `reject` -> `failed`).
 */
export async function markSkippedAndRejectedRows(batchId: string): Promise<void> {
  await db
    .update(adImportRows)
    .set({ status: IMPORT_ROW_STATUS.DUPLICATE })
    .where(
      and(
        eq(adImportRows.batchId, batchId),
        eq(adImportRows.disposition, "skip"),
        eq(adImportRows.status, IMPORT_ROW_STATUS.STAGED)
      )
    );

  const rejectedRows = await db
    .select({
      id: adImportRows.id,
      validationErrors: adImportRows.validationErrors,
    })
    .from(adImportRows)
    .where(
      and(
        eq(adImportRows.batchId, batchId),
        eq(adImportRows.disposition, "reject"),
        eq(adImportRows.status, IMPORT_ROW_STATUS.STAGED)
      )
    );

  for (const row of rejectedRows) {
    const issues = parseIssuesJson(row.validationErrors);
    const firstError = issues.find((i) => i.severity === "error")?.message;
    await db
      .update(adImportRows)
      .set({
        status: IMPORT_ROW_STATUS.FAILED,
        errorMessage: firstError || "Rejected during validation.",
      })
      .where(eq(adImportRows.id, row.id));
  }
}

/**
 * Fetches actionable rows for initial import (`staged`/`pending`) or retry (`failed`),
 * guarded by `crmLeadId IS NULL` for idempotency.
 */
export async function getActionableImportRows(
  batchId: string,
  mode: "initial" | "retry",
  rowIds?: string[]
) {
  const conditions = [
    eq(adImportRows.batchId, batchId),
    inArray(adImportRows.disposition, ["import", "flag"]),
    isNull(adImportRows.crmLeadId),
  ];

  if (mode === "initial") {
    conditions.push(
      inArray(adImportRows.status, [
        IMPORT_ROW_STATUS.STAGED,
        IMPORT_ROW_STATUS.PENDING,
      ])
    );
  } else {
    conditions.push(eq(adImportRows.status, IMPORT_ROW_STATUS.FAILED));
    if (rowIds && rowIds.length > 0) {
      conditions.push(inArray(adImportRows.id, rowIds));
    }
  }

  return await db
    .select()
    .from(adImportRows)
    .where(and(...conditions))
    .orderBy(asc(adImportRows.rowNumber));
}

/**
 * Resets selected failed rows back to `pending` prior to retry execution.
 */
export async function resetRowsForRetry(batchId: string, rowIds: string[]): Promise<void> {
  if (rowIds.length === 0) return;

  await db
    .update(adImportRows)
    .set({
      status: IMPORT_ROW_STATUS.PENDING,
      errorMessage: null,
    })
    .where(
      and(
        eq(adImportRows.batchId, batchId),
        inArray(adImportRows.id, rowIds),
        eq(adImportRows.status, IMPORT_ROW_STATUS.FAILED)
      )
    );
}

/**
 * Renews the active worker lease and updates progress metadata atomically.
 * Returns false if this worker has lost ownership (fenced out).
 */
export async function renewWorkerLeaseAndUpdateProgress(
  batchId: string,
  workerId: string,
  progress: ProgressMetadata
): Promise<boolean> {
  const leaseExpiresAt = Date.now() + 30_000;
  const payload: ProgressMetadata = {
    ...progress,
    workerId,
    leaseExpiresAt,
  };

  const updated = await db
    .update(adImportBatches)
    .set({
      progressMetadata: JSON.stringify(payload),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(adImportBatches.id, batchId),
        eq(adImportBatches.status, IMPORT_BATCH_STATUS.PROCESSING),
        sql`json_extract(${adImportBatches.progressMetadata}, '$.workerId') = ${workerId}`
      )
    )
    .returning({ id: adImportBatches.id });

  return updated.length > 0;
}

/**
 * Atomically claims an expired processing lease via CAS on `updatedAt` and `leaseExpiresAt`.
 * Returns the updated batch if won, or null if another worker owns a valid lease or won the race.
 */
export async function claimStaleProcessingLease(
  batchId: string,
  expectedUpdatedAt: Date,
  nextProgress: ProgressMetadata
) {
  const nowMs = Date.now();
  const [updated] = await db
    .update(adImportBatches)
    .set({
      progressMetadata: JSON.stringify(nextProgress),
      updatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(adImportBatches.id, batchId),
        eq(adImportBatches.status, IMPORT_BATCH_STATUS.PROCESSING),
        eq(adImportBatches.updatedAt, expectedUpdatedAt),
        or(
          sql`json_extract(${adImportBatches.progressMetadata}, '$.leaseExpiresAt') IS NULL`,
          sql`json_extract(${adImportBatches.progressMetadata}, '$.leaseExpiresAt') <= ${nowMs}`
        )
      )
    )
    .returning();

  return updated ?? null;
}

/**
 * Finds processing batches whose worker lease has expired for scheduled recovery.
 */
export async function findStaleProcessingBatches(limit: number = 5) {
  const nowMs = Date.now();
  const fallbackCutoff = new Date(nowMs - 30_000);

  return await db
    .select()
    .from(adImportBatches)
    .where(
      and(
        eq(adImportBatches.status, IMPORT_BATCH_STATUS.PROCESSING),
        or(
          sql`json_extract(${adImportBatches.progressMetadata}, '$.leaseExpiresAt') <= ${nowMs}`,
          and(
            sql`json_extract(${adImportBatches.progressMetadata}, '$.leaseExpiresAt') IS NULL`,
            lt(adImportBatches.updatedAt, fallbackCutoff)
          )
        )
      )
    )
    .orderBy(asc(adImportBatches.updatedAt))
    .limit(limit);
}

/**
 * Persists the per-row outcome after lead intake execution.
 */
export async function updateImportRowOutcome(
  rowId: string,
  outcome: {
    status: "imported" | "duplicate" | "failed";
    crmLeadId?: string | null;
    errorMessage?: string | null;
  },
  executor: DbExecutor = db
): Promise<void> {
  await executor
    .update(adImportRows)
    .set({
      status: outcome.status,
      crmLeadId: outcome.crmLeadId ?? null,
      errorMessage: outcome.errorMessage ?? null,
    })
    .where(eq(adImportRows.id, rowId));
}

/**
 * Authoritatively computes batch counts from `ad_import_rows` and marks the batch COMPLETED,
 * fenced by the active workerId. Returns null if the worker lost ownership.
 */
export async function finalizeBatchProcessing(
  batchId: string,
  workerId: string,
  mode: "initial" | "retry" = "initial"
) {
  const rows = await db
    .select({
      status: adImportRows.status,
      disposition: adImportRows.disposition,
    })
    .from(adImportRows)
    .where(eq(adImportRows.batchId, batchId));

  let importedCount = 0;
  let duplicateCount = 0;
  let failedCount = 0;
  let retryableFailedCount = 0;

  for (const r of rows) {
    if (r.status === IMPORT_ROW_STATUS.IMPORTED) {
      importedCount++;
    } else if (r.status === IMPORT_ROW_STATUS.DUPLICATE) {
      duplicateCount++;
    } else if (r.status === IMPORT_ROW_STATUS.FAILED) {
      failedCount++;
      if (r.disposition === "import" || r.disposition === "flag") {
        retryableFailedCount++;
      }
    }
  }

  const totalProcessableRows = rows.filter(
    (r) => r.disposition === "import" || r.disposition === "flag"
  ).length;

  const progress: ProgressMetadata = {
    stage: "completed",
    mode,
    workerId,
    currentChunk: 0,
    totalChunks: 0,
    processedRows: totalProcessableRows,
    totalProcessableRows,
    importedCount,
    duplicateCount,
    failedCount,
    retryableFailedCount,
    completedAt: Date.now(),
  };

  const [updated] = await db
    .update(adImportBatches)
    .set({
      status: IMPORT_BATCH_STATUS.COMPLETED,
      importedCount,
      duplicateCount,
      failedCount,
      progressMetadata: JSON.stringify(progress),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(adImportBatches.id, batchId),
        eq(adImportBatches.status, IMPORT_BATCH_STATUS.PROCESSING),
        sql`json_extract(${adImportBatches.progressMetadata}, '$.workerId') = ${workerId}`
      )
    )
    .returning();

  if (!updated) {
    return null;
  }

  return {
    batch: updated,
    importedCount,
    duplicateCount,
    failedCount,
    retryableFailedCount,
    totalRows: rows.length,
  };
}
