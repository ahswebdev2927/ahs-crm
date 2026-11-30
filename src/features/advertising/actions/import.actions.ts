"use server";

import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS, IMPORT_BATCH_STATUS } from "../constants";
import {
  getActiveImportSession,
  cancelImportBatch,
  getImportBatchById,
} from "../repositories/import.repository";
import { ensureImportBatchProcessingResumed } from "../services/import-processing.service";
import { listImportHistory } from "../services/import-history.service";
import { AppError } from "@/lib/errors/AppError";

/**
 * Checks for an active staged batch or interrupted session for refresh recovery.
 */
export async function getActiveImportSessionAction() {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  return await getActiveImportSession(user.id);
}

/**
 * Cancels an import batch and records an audit log entry.
 */
export async function cancelImportBatchAction(batchId: string) {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  return await cancelImportBatch(batchId, user.id);
}

/**
 * Retrieves paginated list of previous import batches for the history view.
 */
export async function getImportBatchesAction(
  page: number = 1,
  limit: number = 10,
  status?: string,
  search?: string
) {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  return await listImportHistory(user, { page, limit, status, search });
}

/**
 * Retrieves progress for a specific batch.
 */
export async function getImportBatchProgressAction(batchId: string) {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const batch = await getImportBatchById(batchId);
  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  const isManager = user.role.code === "super_admin" || user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);
  if (batch.createdById !== user.id && !isManager) {
    throw new AppError("You do not have permission to view progress for this import batch.", 403, "FORBIDDEN");
  }

  if (batch.status === IMPORT_BATCH_STATUS.PROCESSING) {
    const didResume = await ensureImportBatchProcessingResumed(batch.id);
    if (didResume) {
      const refreshed = await getImportBatchById(batch.id);
      if (refreshed) {
        batch.progressMetadata = refreshed.progressMetadata;
        batch.status = refreshed.status;
      }
    }
  }

  const metadata = batch.progressMetadata ? JSON.parse(batch.progressMetadata) : {};

  return {
    batchId: batch.id,
    status: batch.status,
    stage: metadata.stage || "unknown",
    mode: metadata.mode,
    currentChunk: metadata.currentChunk || 0,
    totalChunks: metadata.totalChunks || 0,
    stagedRows: metadata.stagedRows || 0,
    totalRows: batch.totalRows || metadata.totalRows || 0,
    processedRows: metadata.processedRows || 0,
    totalProcessableRows: metadata.totalProcessableRows || 0,
    importedCount: metadata.importedCount ?? batch.importedCount ?? 0,
    duplicateCount: metadata.duplicateCount ?? batch.duplicateCount ?? 0,
    failedCount: metadata.failedCount ?? batch.failedCount ?? 0,
    retryableFailedCount: metadata.retryableFailedCount ?? 0,
    errorMessage: metadata.errorMessage,
    errorCode: metadata.errorCode,
  };
}
