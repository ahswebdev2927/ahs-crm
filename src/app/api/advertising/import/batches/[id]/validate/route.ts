import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { validateBatchBodySchema } from "@/features/advertising/schemas/import-preview.schema";
import { runAndPersistBatchValidation } from "@/features/advertising/repositories/import.repository";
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
  const parsed = validateBatchBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      parsed.error.issues[0]?.message || "Invalid validation request body.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);

  const result = await runAndPersistBatchValidation(
    batchId,
    user.id,
    canManageAll,
    parsed.data.force
  );

  return successResponse({
    statusCode: 200,
    message: result.cached
      ? "Validation summary loaded from persisted snapshot."
      : "Batch validation completed.",
    data: result,
  });
});
