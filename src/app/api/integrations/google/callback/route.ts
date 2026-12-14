import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { createSafeRelativeRedirect } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_STATE_COOKIE,
} from "@/features/advertising/constants/google.constants";
import { completeGoogleOAuthCallback } from "@/features/advertising/services/google-oauth.service";

function buildRedirectWithClearedCookie(targetPath: string): NextResponse {
  const response = createSafeRelativeRedirect(targetPath);
  const isSecure =
    process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

  response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: GOOGLE_OAUTH_CALLBACK_PATH,
    maxAge: 0,
  });

  return response;
}

export const GET = withErrorHandling(async (request: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const encryptedStateCookie = request.cookies.get(GOOGLE_OAUTH_STATE_COOKIE)?.value;

  const searchParams = request.nextUrl.searchParams;
  const rawQuery: Record<string, string | undefined> = {
    code: searchParams.get("code") ?? undefined,
    state: searchParams.get("state") ?? undefined,
    scope: searchParams.get("scope") ?? undefined,
    error: searchParams.get("error") ?? undefined,
    error_description: searchParams.get("error_description") ?? undefined,
  };

  try {
    await completeGoogleOAuthCallback({
      rawQuery,
      encryptedStateCookie,
      currentUserId: user.id,
      ownershipScope: { ownershipType: "ahs", customerId: null },
    });

    return buildRedirectWithClearedCookie("/advertising/integrations?google=connected");
  } catch (error) {
    if (error instanceof AppError) {
      const safeReason = encodeURIComponent(error.errorCode ?? "GOOGLE_CALLBACK_ERROR");
      return buildRedirectWithClearedCookie(
        `/advertising/integrations?google=error&reason=${safeReason}`
      );
    }

    logger.error(
      {
        event: "GOOGLE_OAUTH_CALLBACK_UNEXPECTED_ERROR",
        userId: user.id,
        errorName: error instanceof Error ? error.name : "UnknownError",
      },
      "Unexpected error during Google OAuth callback"
    );

    return buildRedirectWithClearedCookie(
      "/advertising/integrations?google=error&reason=GOOGLE_CALLBACK_FAILED"
    );
  }
});
