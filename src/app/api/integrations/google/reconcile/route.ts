import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_RECONCILE_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { googleReconcileRequestSchema } from "@/features/advertising/schemas/google-recovery.schema";
import { triggerManualGoogleReconciliation } from "@/features/advertising/services/google-recovery.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_RECONCILE_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_RECONCILE_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_RECONCILE_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = googleReconcileRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Google reconciliation request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await triggerManualGoogleReconciliation(user.id, parsed.data);

  return successResponse({
    statusCode: data.alreadyQueued || data.executed ? 200 : 202,
    message: data.executed
      ? "Google reconciliation completed."
      : data.alreadyQueued
        ? "A Google reconciliation job is already queued or running."
        : "Google reconciliation job queued.",
    data,
  });
});
