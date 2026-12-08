import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_JOB_RETRY_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import { metaRetryJobsRequestSchema } from "@/features/advertising/schemas/meta-recovery.schema";
import { retryMetaSyncJobs } from "@/features/advertising/services/meta-recovery.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_JOB_RETRY_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_JOB_RETRY_RATE_LIMIT.LIMIT,
    windowMs: META_JOB_RETRY_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = metaRetryJobsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Meta job retry request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await retryMetaSyncJobs(user.id, parsed.data);

  return successResponse({
    statusCode: 200,
    message:
      data.requeuedCount === 0
        ? "No eligible failed Meta sync jobs found to retry."
        : `Requeued ${data.requeuedCount} failed Meta sync job(s).`,
    data,
  });
});
