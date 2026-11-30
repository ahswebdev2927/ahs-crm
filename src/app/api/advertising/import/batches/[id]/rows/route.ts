import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { listImportBatchRowsForUser } from "@/features/advertising/services/import-history.service";
import { AppError } from "@/lib/errors/AppError";

export const GET = withErrorHandling(async (request: NextRequest, context) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const id = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";
  if (!id) {
    throw new AppError("Batch ID is required.", 400, "MISSING_BATCH_ID");
  }

  const { searchParams } = new URL(request.url);
  const result = await listImportBatchRowsForUser(user, id, {
    page: searchParams.get("page") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
    filter: searchParams.get("filter") ?? undefined,
    search: searchParams.get("search") ?? undefined,
  });

  return successResponse({
    statusCode: 200,
    message: "Import batch rows retrieved.",
    data: result,
  });
});
