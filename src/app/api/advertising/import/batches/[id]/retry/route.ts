import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { retryImportBodySchema } from "@/features/advertising/schemas/import-processing.schema";
import { retryFailedImportRows } from "@/features/advertising/services/import-processing.service";
import { AppError } from "@/lib/errors/AppError";

export const POST = withErrorHandling(async (request: NextRequest, context) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const batchId = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";
  if (!batchId) {
    throw new AppError("Batch ID is required.", 400, "MISSING_BATCH_ID");
  }

  const rawBody = await request.json().catch(() => ({}));
  const parsed = retryImportBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      parsed.error.issues[0]?.message || "Invalid retry request payload.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);

  const result = await retryFailedImportRows(
    batchId,
    user.id,
    canManageAll,
    parsed.data.rowIds
  );

  return successResponse({
    statusCode: 202,
    message: "Failed rows queued for retry.",
    data: result,
  });
});
