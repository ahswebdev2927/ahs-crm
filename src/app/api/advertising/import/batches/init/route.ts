import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { createDraftImportBatch, cleanupStaleDraftBatches } from "@/features/advertising/repositories/import.repository";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { z } from "zod";

const initBatchSchema = z.object({
  fileName: z.string().min(1, "File name is required"),
  fileSize: z.number().positive("File size must be positive"),
});

export const POST = withErrorHandling(async (request: NextRequest) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const body = await request.json();
  const validated = initBatchSchema.parse(body);

  // Clean up stale abandoned draft batches for this user
  await cleanupStaleDraftBatches(user.id);

  const batch = await createDraftImportBatch({
    fileName: validated.fileName,
    fileSize: validated.fileSize,
    userId: user.id,
  });

  return successResponse({
    statusCode: 201,
    message: "Import batch session initialized.",
    data: { batchId: batch.id },
  });
});
