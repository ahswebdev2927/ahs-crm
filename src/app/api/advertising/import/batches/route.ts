import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { listImportHistory } from "@/features/advertising/services/import-history.service";

export const GET = withErrorHandling(async (request: NextRequest) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const { searchParams } = new URL(request.url);
  const result = await listImportHistory(user, {
    page: searchParams.get("page") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
    status: searchParams.get("status") ?? undefined,
    search: searchParams.get("search") ?? undefined,
  });

  return successResponse({
    statusCode: 200,
    message: "Import history retrieved.",
    data: result,
  });
});
