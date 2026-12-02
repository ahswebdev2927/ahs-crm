import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  META_OAUTH_CALLBACK_PATH,
  META_OAUTH_STATE_COOKIE,
} from "@/features/advertising/constants/meta.constants";
import { completeMetaOAuthCallback } from "@/features/advertising/services/meta-oauth.service";

function buildRedirectWithClearedCookie(request: NextRequest, targetPath: string): NextResponse {
  const response = NextResponse.redirect(new URL(targetPath, request.url));
  const isSecure =
    process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

  response.cookies.set(META_OAUTH_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: META_OAUTH_CALLBACK_PATH,
    maxAge: 0,
  });

  return response;
}

export const GET = withErrorHandling(async (request: NextRequest) => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  const encryptedStateCookie = request.cookies.get(META_OAUTH_STATE_COOKIE)?.value;

  const searchParams = request.nextUrl.searchParams;
  const rawQuery: Record<string, string | undefined> = {
    code: searchParams.get("code") ?? undefined,
    state: searchParams.get("state") ?? undefined,
    error: searchParams.get("error") ?? undefined,
    error_reason: searchParams.get("error_reason") ?? undefined,
    error_description: searchParams.get("error_description") ?? undefined,
  };

  try {
    await completeMetaOAuthCallback({
      rawQuery,
      encryptedStateCookie,
      currentUserId: user.id,
      ownershipScope: { ownershipType: "ahs", customerId: null },
    });

    return buildRedirectWithClearedCookie(request, "/advertising/integrations?meta=connected");
  } catch (error) {
    if (error instanceof AppError) {
      const safeReason = encodeURIComponent(error.errorCode ?? "META_CALLBACK_ERROR");
      return buildRedirectWithClearedCookie(
        request,
        `/advertising/integrations?meta=error&reason=${safeReason}`
      );
    }

    logger.error(
      {
        event: "META_OAUTH_CALLBACK_UNEXPECTED_ERROR",
        userId: user.id,
        errorName: error instanceof Error ? error.name : "UnknownError",
      },
      "Unexpected error during Meta OAuth callback"
    );

    return buildRedirectWithClearedCookie(
      request,
      "/advertising/integrations?meta=error&reason=META_CALLBACK_FAILED"
    );
  }
});
