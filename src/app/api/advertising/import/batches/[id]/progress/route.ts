import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { getImportBatchById } from "@/features/advertising/repositories/import.repository";
import { ensureImportBatchProcessingResumed } from "@/features/advertising/services/import-processing.service";
import { ADVERTISING_PERMISSIONS, IMPORT_BATCH_STATUS } from "@/features/advertising/constants";
import { AppError } from "@/lib/errors/AppError";

export const GET = withErrorHandling(async (_request: NextRequest, context) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const id = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";

  if (!id) {
    throw new AppError("Batch ID is required.", 400, "MISSING_BATCH_ID");
  }

  const batch = await getImportBatchById(id);

  if (!batch) {
    throw new AppError("Import batch not found.", 404, "BATCH_NOT_FOUND");
  }

  // Enforce batch ownership (creators can access their batch; users with advertising:manage can access any)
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

  return successResponse({
    statusCode: 200,
    message: "Batch progress retrieved.",
    data: {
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
    },
  });
});
