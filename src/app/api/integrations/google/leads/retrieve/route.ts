import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_LEAD_RETRIEVAL_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { googleLeadRetrieveRequestSchema } from "@/features/advertising/schemas/google-lead.schema";
import {
  processPendingGoogleLeadRetrievalJobs,
  retrieveAndStageSingleGoogleLead,
} from "@/features/advertising/services/google-lead-retrieval.service";

export const POST = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_LEAD_RETRIEVAL_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_LEAD_RETRIEVAL_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_LEAD_RETRIEVAL_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await req.json().catch(() => ({}));
  const parsed = googleLeadRetrieveRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Google lead retrieval request.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const input = parsed.data;

  if (input.mode === "fetch_single") {
    const data = await retrieveAndStageSingleGoogleLead(user.id, {
      leadId: input.leadId!,
      accountId: input.accountId!,
    });

    return successResponse({
      statusCode: 200,
      message: "Google lead retrieved and staged.",
      data,
    });
  }

  const data = await processPendingGoogleLeadRetrievalJobs({
    limit: input.limit,
    triggeredByUserId: user.id,
  });

  return successResponse({
    statusCode: 200,
    message:
      data.claimed === 0
        ? "No pending Google lead retrieval jobs to process."
        : "Processed Google lead retrieval jobs.",
    data,
  });
});
