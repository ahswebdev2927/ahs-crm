import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import {
  lockBatchForUpload,
  stageUnifiedRowsInChunks,
  markBatchFailed,
} from "@/features/advertising/repositories/import.repository";
import { parseSpreadsheetComplete } from "@/features/advertising/services/file-parser.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { AppError } from "@/lib/errors/AppError";

const uploadOptionsSchema = z.object({
  selectedSheet: z.string().trim().min(1).optional(),
  headerRowNumber: z.coerce.number().int().positive().optional(),
});

export const POST = withErrorHandling(async (request: NextRequest) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const formData = await request.formData();
  const batchId = formData.get("batchId");
  const file = formData.get("file");
  const rawSelectedSheet = formData.get("selectedSheet");
  const rawHeaderRowNumber = formData.get("headerRowNumber");

  if (!batchId || typeof batchId !== "string") {
    throw new AppError("Missing or invalid batchId.", 400, "INVALID_BATCH_ID");
  }

  if (!file || !(file instanceof File)) {
    throw new AppError("No valid file provided in upload request.", 400, "MISSING_FILE");
  }

  const parsedOptions = uploadOptionsSchema.safeParse({
    selectedSheet: typeof rawSelectedSheet === "string" && rawSelectedSheet.trim() !== "" ? rawSelectedSheet : undefined,
    headerRowNumber:
      typeof rawHeaderRowNumber === "string" && rawHeaderRowNumber.trim() !== "" ? rawHeaderRowNumber : undefined,
  });

  if (!parsedOptions.success) {
    throw new AppError("Invalid worksheet or header row selection parameters.", 400, "INVALID_UPLOAD_OPTIONS");
  }

  // 1. Lock batch into STAGING status (verifies ownership & prevents concurrent uploads)
  await lockBatchForUpload(batchId, user.id, file.size, file.name);

  // 2. Read file buffer
  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  try {
    // 3. Parse ONLY the selected worksheet (with archive checks, header validation, row bounds)
    const parsed = await parseSpreadsheetComplete(buffer, file.name, parsedOptions.data);

    // 4. Persist complete raw rows across at most 5 chunks with idempotency checks
    const stagedBatch = await stageUnifiedRowsInChunks(batchId, parsed.flattenedRows, {
      selectedSheet: parsed.selectedSheet,
      headerRowNumber: parsed.headerRowNumber,
    });

    return successResponse({
      statusCode: 200,
      message: "Spreadsheet uploaded and staged successfully.",
      data: {
        batchId: stagedBatch.id,
        fileName: stagedBatch.fileName,
        fileSize: stagedBatch.fileSize,
        selectedSheet: parsed.selectedSheet,
        headerRowNumber: parsed.headerRowNumber,
        totalRows: stagedBatch.totalRows,
        sheets: parsed.sheets,
        status: stagedBatch.status,
      },
    });
  } catch (err: unknown) {
    const errorObj = err instanceof AppError
      ? { message: err.message, code: err.errorCode }
      : { message: err instanceof Error ? err.message : "Unknown upload error", code: "UPLOAD_FAILED" };

    // Explicitly transition batch to FAILED status with diagnostic metadata
    await markBatchFailed(batchId, errorObj);

    throw err;
  }
});
