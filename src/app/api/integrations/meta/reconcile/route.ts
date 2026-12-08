import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_RECONCILE_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import { metaReconcileRequestSchema } from "@/features/advertising/schemas/meta-recovery.schema";
import { triggerManualMetaReconciliation } from "@/features/advertising/services/meta-recovery.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_RECONCILE_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_RECONCILE_RATE_LIMIT.LIMIT,
    windowMs: META_RECONCILE_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = metaReconcileRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Meta reconciliation request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await triggerManualMetaReconciliation(user.id, parsed.data);

  return successResponse({
    statusCode: data.alreadyQueued ? 200 : 202,
    message: data.alreadyQueued
      ? "A Meta reconciliation job is already queued or running."
      : "Meta reconciliation job queued.",
    data,
  });
});
