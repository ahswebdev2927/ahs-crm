import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_LEAD_PROCESSING_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { googleLeadProcessRequestSchema } from "@/features/advertising/schemas/google-lead.schema";
import {
  processPendingGoogleLeadProcessingJobs,
  processSingleStagedGoogleLead,
} from "@/features/advertising/services/google-lead-processing.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_LEAD_PROCESSING_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_LEAD_PROCESSING_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_LEAD_PROCESSING_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = googleLeadProcessRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Google lead processing request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const input = parsed.data;

  if (input.mode === "process_single") {
    const data = await processSingleStagedGoogleLead({
      incomingLeadId: input.incomingLeadId!,
      triggeredByUserId: user.id,
      allowRetryStatuses: input.allowRetryStatuses,
    });

    return successResponse({
      statusCode: 200,
      message: "Google incoming lead processed.",
      data,
    });
  }

  const data = await processPendingGoogleLeadProcessingJobs({
    limit: input.limit,
    triggeredByUserId: user.id,
  });

  return successResponse({
    statusCode: 200,
    message:
      data.claimed === 0
        ? "No pending Google lead processing jobs to run."
        : "Processed pending Google lead jobs.",
    data,
  });
});
