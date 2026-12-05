import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  getMetaAdvertisingHierarchy,
  getMetaSyncStatus,
} from "@/features/advertising/services/meta-sync.service";

export const GET = withErrorHandling(async () => {
  await checkPermission(ADVERTISING_PERMISSIONS.VIEW);

  const scope = { ownershipType: "ahs" as const, customerId: null };
  const [hierarchy, syncStatus] = await Promise.all([
    getMetaAdvertisingHierarchy(scope),
    getMetaSyncStatus(scope),
  ]);

  return successResponse({
    statusCode: 200,
    message: "Advertising hierarchy retrieved.",
    data: { hierarchy, syncStatus },
  });
});
