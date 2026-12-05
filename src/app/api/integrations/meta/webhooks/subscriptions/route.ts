import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { META_WEBHOOK_SUBSCRIPTION_RATE_LIMIT } from "@/features/advertising/constants/meta.constants";
import { metaPageSubscriptionActionSchema } from "@/features/advertising/schemas/meta-webhook.schema";
import {
  getMetaWebhookSubscriptionsStatus,
  manageMetaPageWebhookSubscription,
} from "@/features/advertising/services/meta-webhook.service";

export const GET = withErrorHandling(async () => {
  await checkPermission(ADVERTISING_PERMISSIONS.VIEW);

  const data = await getMetaWebhookSubscriptionsStatus({
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Meta webhook subscription status retrieved.",
    data,
  });
});

export const POST = withErrorHandling(async (request: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: META_WEBHOOK_SUBSCRIPTION_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: META_WEBHOOK_SUBSCRIPTION_RATE_LIMIT.LIMIT,
    windowMs: META_WEBHOOK_SUBSCRIPTION_RATE_LIMIT.WINDOW_MS,
  });

  const body = await request.json().catch(() => null);
  const input = metaPageSubscriptionActionSchema.parse(body);

  const data = await manageMetaPageWebhookSubscription(
    user.id,
    { ownershipType: "ahs", customerId: null },
    input
  );

  return successResponse({
    statusCode: 200,
    message: "Meta Page webhook subscription updated.",
    data,
  });
});
