import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  GOOGLE_DISCOVERY_RATE_LIMIT,
  GOOGLE_SAVE_ACCOUNTS_RATE_LIMIT,
} from "@/features/advertising/constants/google.constants";
import { saveGoogleAccountsSelectionSchema } from "@/features/advertising/schemas/google-discovery.schema";
import {
  discoverGoogleAccounts,
  saveSelectedGoogleAccounts,
} from "@/features/advertising/services/google-discovery.service";

export const GET = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_DISCOVERY_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_DISCOVERY_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_DISCOVERY_RATE_LIMIT.WINDOW_MS,
  });

  const data = await discoverGoogleAccounts({
    ownershipType: "ahs",
    customerId: null,
  });

  return successResponse({
    statusCode: 200,
    message: "Google Ads MCC and child accounts discovered.",
    data,
  });
});

export const PUT = withErrorHandling(async (request: Request) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const ip = await getClientIp();

  await checkRateLimit({
    key: GOOGLE_SAVE_ACCOUNTS_RATE_LIMIT.KEY,
    identifier: `${user.id}:${ip}`,
    limit: GOOGLE_SAVE_ACCOUNTS_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_SAVE_ACCOUNTS_RATE_LIMIT.WINDOW_MS,
  });

  const body = await request.json().catch(() => null);
  const parsed = saveGoogleAccountsSelectionSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      "Invalid Google child accounts selection payload.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const result = await saveSelectedGoogleAccounts(
    user.id,
    { ownershipType: "ahs", customerId: null },
    parsed.data
  );

  return successResponse({
    statusCode: 200,
    message: "Connected Google Ads child accounts updated.",
    data: result,
  });
});
