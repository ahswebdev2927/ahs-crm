import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_HEALTH_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import {
  googleHealthQuerySchema,
  type GoogleOwnershipScope,
} from "@/features/advertising/schemas/google-oauth.schema";
import { getGoogleConnectionHealth } from "@/features/advertising/services/google-oauth.service";

export const GET = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.VIEW);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_HEALTH_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_HEALTH_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_HEALTH_RATE_LIMIT.WINDOW_MS,
  });

  const params = req.nextUrl.searchParams;
  const parsed = googleHealthQuerySchema.safeParse({
    ownershipType: params.get("ownershipType") ?? undefined,
    customerId: params.get("customerId") ?? undefined,
  });

  if (!parsed.success) {
    throw new AppError(
      "Invalid Google health query parameters.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const scope: GoogleOwnershipScope =
    parsed.data.ownershipType === "client"
      ? { ownershipType: "client", customerId: parsed.data.customerId! }
      : { ownershipType: "ahs", customerId: null };

  const data = await getGoogleConnectionHealth(scope);

  return successResponse({
    statusCode: 200,
    message: "Google Ads integration health retrieved.",
    data,
  });
});
