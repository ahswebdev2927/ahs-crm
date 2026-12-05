import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_SYNC_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import {
  getMetaSyncStatus,
  syncMetaMetadata,
} from "@/features/advertising/services/meta-sync.service";

export const GET = withErrorHandling(async () => {
  await checkPermission(ADVERTISING_PERMISSIONS.VIEW);

  const data = await getMetaSyncStatus({
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Meta sync status retrieved.",
    data,
  });
});

export const POST = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_SYNC_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_SYNC_RATE_LIMIT.LIMIT,
    windowMs: META_SYNC_RATE_LIMIT.WINDOW_MS,
  });

  const data = await syncMetaMetadata(user.id, {
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: data.partialFailure
      ? "Meta metadata synchronized with warnings."
      : "Meta metadata synchronized.",
    data,
  });
});
