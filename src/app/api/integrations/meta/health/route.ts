import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_HEALTH_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import { metaHealthQuerySchema } from "@/features/advertising/schemas/meta-recovery.schema";
import { getMetaConnectionHealth } from "@/features/advertising/services/meta-recovery.service";

export const GET = withErrorHandling(async (req: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.VIEW);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_HEALTH_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_HEALTH_RATE_LIMIT.LIMIT,
    windowMs: META_HEALTH_RATE_LIMIT.WINDOW_MS,
  });

  const params = req.nextUrl.searchParams;
  const parsed = metaHealthQuerySchema.safeParse({
    ownershipType: params.get("ownershipType") ?? undefined,
    customerId: params.get("customerId") ?? undefined,
  });

  if (!parsed.success) {
    throw new AppError(
      "Invalid Meta health query parameters.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await getMetaConnectionHealth(parsed.data);

  return successResponse({
    statusCode: 200,
    message: "Meta integration health retrieved.",
    data,
  });
});
