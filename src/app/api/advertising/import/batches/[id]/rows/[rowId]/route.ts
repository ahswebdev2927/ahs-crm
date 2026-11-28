import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getBatchRowInspection } from "@/features/advertising/repositories/import.repository";
import { AppError } from "@/lib/errors/AppError";

export const GET = withErrorHandling(async (_request: NextRequest, context) => {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const batchId = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";
  const rowId = Array.isArray(rawParams?.rowId) ? rawParams.rowId[0] : rawParams?.rowId || "";

  if (!batchId || !rowId) {
    throw new AppError("Batch ID and Row ID are required.", 400, "MISSING_PARAMS");
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);
  const canViewLeads =
    user.role.code === "super_admin" ||
    user.permissions.includes("leads:view") ||
    user.permissions.includes("leads:manage");

  const result = await getBatchRowInspection(
    batchId,
    rowId,
    user.id,
    canManageAll,
    canViewLeads
  );

  return successResponse({
    statusCode: 200,
    message: "Import row details retrieved.",
    data: result,
  });
});
