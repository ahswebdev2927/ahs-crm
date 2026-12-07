import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_LEAD_PROCESSING_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import { metaLeadProcessRequestSchema } from "@/features/advertising/schemas/meta-lead.schema";
import {
  processPendingMetaLeadProcessingJobs,
  processSingleStagedMetaLead,
} from "@/features/advertising/services/meta-lead-processing.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_LEAD_PROCESSING_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_LEAD_PROCESSING_RATE_LIMIT.LIMIT,
    windowMs: META_LEAD_PROCESSING_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = metaLeadProcessRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Meta lead processing request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const input = parsed.data;

  if (input.mode === "process_single") {
    const data = await processSingleStagedMetaLead({
      incomingLeadId: input.incomingLeadId!,
      triggeredByUserId: user.id,
      allowRetryStatuses: input.allowRetryStatuses,
    });

    return successResponse({
      statusCode: 200,
      message: "Meta incoming lead processed.",
      data,
    });
  }

  const data = await processPendingMetaLeadProcessingJobs({
    limit: input.limit,
    triggeredByUserId: user.id,
  });

  return successResponse({
    statusCode: 200,
    message:
      data.claimed === 0
        ? "No pending Meta lead processing jobs to run."
        : "Processed pending Meta lead jobs.",
    data,
  });
});
