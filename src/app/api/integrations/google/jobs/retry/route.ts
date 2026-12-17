import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_JOB_RETRY_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { googleRetryJobsRequestSchema } from "@/features/advertising/schemas/google-recovery.schema";
import { retryGoogleSyncJobs } from "@/features/advertising/services/google-recovery.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_JOB_RETRY_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_JOB_RETRY_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_JOB_RETRY_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = googleRetryJobsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Google job retry request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await retryGoogleSyncJobs(user.id, parsed.data);

  return successResponse({
    statusCode: 200,
    message:
      data.requeuedCount === 0
        ? "No eligible failed or retrying Google sync jobs found."
        : `Requeued ${data.requeuedCount} Google sync job(s).`,
    data,
  });
});
