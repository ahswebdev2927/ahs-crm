import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_VERIFY_ACCOUNTS_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { verifyConnectedGoogleAccounts } from "@/features/advertising/services/google-discovery.service";

export const POST = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_VERIFY_ACCOUNTS_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_VERIFY_ACCOUNTS_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_VERIFY_ACCOUNTS_RATE_LIMIT.WINDOW_MS,
  });

  const data = await verifyConnectedGoogleAccounts(user.id, {
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Google Ads MCC and connected accounts verified.",
    data,
  });
});
