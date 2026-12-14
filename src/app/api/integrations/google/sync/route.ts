import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_SYNC_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import {
  getGoogleSyncStatus,
  syncGoogleMetadata,
} from "@/features/advertising/services/google-sync.service";

export const GET = withErrorHandling(async () => {
  await checkPermission(ADVERTISING_PERMISSIONS.VIEW);

  const data = await getGoogleSyncStatus({
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Google Ads sync status retrieved.",
    data,
  });
});

export const POST = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_SYNC_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_SYNC_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_SYNC_RATE_LIMIT.WINDOW_MS,
  });

  const data = await syncGoogleMetadata(user.id, {
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: data.partialFailure
      ? "Google Ads metadata synchronized with warnings."
      : "Google Ads metadata synchronized.",
    data,
  });
});
