import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  META_DISCOVERY_RATE_LIMIT,
  META_SAVE_ASSETS_RATE_LIMIT,
} from "@/features/advertising/constants/meta.constants";
import { saveMetaAssetsSelectionSchema } from "@/features/advertising/schemas/meta-discovery.schema";
import {
  discoverMetaAssets,
  saveSelectedMetaAssets,
} from "@/features/advertising/services/meta-discovery.service";

export const GET = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_DISCOVERY_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_DISCOVERY_RATE_LIMIT.LIMIT,
    windowMs: META_DISCOVERY_RATE_LIMIT.WINDOW_MS,
  });

  const data = await discoverMetaAssets({
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Meta assets discovered.",
    data,
  });
});

export const PUT = withErrorHandling(async (request: Request) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_SAVE_ASSETS_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_SAVE_ASSETS_RATE_LIMIT.LIMIT,
    windowMs: META_SAVE_ASSETS_RATE_LIMIT.WINDOW_MS,
  });

  const body = await request.json().catch(() => null);
  const input = saveMetaAssetsSelectionSchema.parse(body);

  const result = await saveSelectedMetaAssets(
    user.id,
    { ownershipType: "ahs", customerId: null },
    input
  );

  return successResponse({
    statusCode: 200,
    message: "Connected Meta assets updated.",
    data: result,
  });
});
