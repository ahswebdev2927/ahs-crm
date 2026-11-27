import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { columnMappingConfigSchema } from "@/features/advertising/schemas/column-mapping.schema";
import { suggestColumnMapping } from "@/features/advertising/services/column-mapping.service";
import {
  getBatchMappingContext,
  saveBatchColumnMapping,
} from "@/features/advertising/repositories/import.repository";
import { AppError } from "@/lib/errors/AppError";

async function resolveMappingAuth(context: { params?: Promise<Record<string, string | string[]>> } | undefined) {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const rawParams = await context?.params;
  const batchId = Array.isArray(rawParams?.id) ? rawParams.id[0] : rawParams?.id || "";
  if (!batchId) {
    throw new AppError("Batch ID is required.", 400, "MISSING_BATCH_ID");
  }

  const canManageAll =
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE);

  return { user, batchId, canManageAll };
}

export const GET = withErrorHandling(async (_request: NextRequest, context) => {
  const { user, batchId, canManageAll } = await resolveMappingAuth(context);

  const mappingContext = await getBatchMappingContext(batchId, user.id, canManageAll);
  const suggestedMapping = suggestColumnMapping(mappingContext.headers);

  return successResponse({
    statusCode: 200,
    message: "Batch column mapping context retrieved.",
    data: {
      ...mappingContext,
      suggestedMapping,
    },
  });
});

export const PUT = withErrorHandling(async (request: NextRequest, context) => {
  const { user, batchId, canManageAll } = await resolveMappingAuth(context);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    throw new AppError("Invalid JSON request body.", 400, "INVALID_JSON");
  }

  const parsed = columnMappingConfigSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      parsed.error.issues[0]?.message || "Invalid column mapping configuration.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const result = await saveBatchColumnMapping(batchId, user.id, canManageAll, parsed.data);

  return successResponse({
    statusCode: 200,
    message: "Column mapping saved successfully.",
    data: result,
  });
});
