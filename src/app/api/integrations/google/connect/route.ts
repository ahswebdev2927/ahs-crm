import { NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { createSafeRelativeRedirect } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_STATE_COOKIE,
  GOOGLE_OAUTH_STATE_TTL_SECONDS,
} from "@/features/advertising/constants/google.constants";
import { createGoogleAuthSession } from "@/features/advertising/services/google-oauth.service";

export const GET = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);

  try {
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(user.id, {
      ownershipType: "ahs",
      customerId: null,
    });

    const response = NextResponse.redirect(authUrl);
    const isSecure =
      process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

    response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, encryptedStateCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecure,
      path: GOOGLE_OAUTH_CALLBACK_PATH,
      maxAge: GOOGLE_OAUTH_STATE_TTL_SECONDS,
    });

    return response;
  } catch (error) {
    if (error instanceof AppError) {
      const safeReason = encodeURIComponent(error.errorCode ?? "GOOGLE_CONFIG_ERROR");
      return createSafeRelativeRedirect(
        `/advertising/integrations?google=error&reason=${safeReason}`
      );
    }
    throw error;
  }
});
