import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getImportBatchDetailForUser } from "@/features/advertising/services/import-history.service";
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

  const batch = await getImportBatchDetailForUser(user, id);

  return successResponse({
    statusCode: 200,
    message: "Import batch details retrieved.",
    data: { batch },
  });
});
