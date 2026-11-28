import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { importPreviewQuerySchema } from "@/features/advertising/schemas/import-preview.schema";
import { getBatchPreviewPage } from "@/features/advertising/repositories/import.repository";
import { AppError } from "@/lib/errors/AppError";

export const GET = withErrorHandling(async (request: NextRequest, context) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const batchId = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";
  if (!batchId) {
    throw new AppError("Batch ID is required.", 400, "MISSING_BATCH_ID");
  }

  const searchParams = request.nextUrl.searchParams;
  const parsed = importPreviewQuerySchema.safeParse({
    page: searchParams.get("page") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
    status: searchParams.get("status") ?? undefined,
    disposition: searchParams.get("disposition") ?? undefined,
    search: searchParams.get("search") ?? undefined,
  });

  if (!parsed.success) {
    throw new AppError(
      parsed.error.issues[0]?.message || "Invalid preview query parameters.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);
  const canViewLeads =
    user.role.code === "super_admin" ||
    user.permissions.includes("leads:view") ||
    user.permissions.includes("leads:manage");

  const result = await getBatchPreviewPage(
    batchId,
    user.id,
    canManageAll,
    canViewLeads,
    parsed.data
  );

  return successResponse({
    statusCode: 200,
    message: "Import preview retrieved.",
    data: result,
  });
});
