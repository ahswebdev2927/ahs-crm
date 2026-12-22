import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { createSafeRelativeRedirect } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  META_OAUTH_CALLBACK_PATH,
  META_OAUTH_STATE_COOKIE,
  META_OAUTH_STATE_TTL_SECONDS,
} from "@/features/advertising/constants/meta.constants";
import { createMetaAuthSession } from "@/features/advertising/services/meta-oauth.service";
import { isMetaMockModeEnabled } from "@/features/advertising/services/__mocks__/meta-mock-config";

export const GET = withErrorHandling(async (request: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);

  try {
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(user.id, {
      ownershipType: "ahs",
      customerId: null,
    });

    const redirectTarget = isMetaMockModeEnabled()
      ? (() => {
          const parsed = new URL(authUrl);
          return new URL(`${parsed.pathname}${parsed.search}`, request.url).toString();
        })()
      : authUrl;

    const response = NextResponse.redirect(redirectTarget);
    const isSecure =
      process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

    response.cookies.set(META_OAUTH_STATE_COOKIE, encryptedStateCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecure,
      path: META_OAUTH_CALLBACK_PATH,
      maxAge: META_OAUTH_STATE_TTL_SECONDS,
    });

    return response;
  } catch (error) {
    if (error instanceof AppError) {
      const safeReason = encodeURIComponent(error.errorCode ?? "META_CONFIG_ERROR");
      return createSafeRelativeRedirect(
        `/advertising/integrations?meta=error&reason=${safeReason}`
      );
    }
    throw error;
  }
});
