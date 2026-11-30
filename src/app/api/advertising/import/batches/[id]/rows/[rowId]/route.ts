import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  getBatchRowInspection,
  updateBatchRowDisposition,
} from "@/features/advertising/repositories/import.repository";
import { updateRowDispositionBodySchema } from "@/features/advertising/schemas/import-preview.schema";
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

export const PATCH = withErrorHandling(async (request: NextRequest, context) => {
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

  const rawBody = await request.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") {
    throw new AppError("Request body must be a JSON object.", 400, "INVALID_REQUEST_BODY");
  }

  const parsed = updateRowDispositionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      parsed.error.issues[0]?.message || "Invalid row action.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);

  const result = await updateBatchRowDisposition(
    batchId,
    rowId,
    user.id,
    canManageAll,
    parsed.data.action
  );

  return successResponse({
    statusCode: 200,
    message: "Row action updated.",
    data: result,
  });
});
