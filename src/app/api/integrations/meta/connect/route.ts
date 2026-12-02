import { NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  META_OAUTH_CALLBACK_PATH,
  META_OAUTH_STATE_COOKIE,
  META_OAUTH_STATE_TTL_SECONDS,
} from "@/features/advertising/constants/meta.constants";
import { createMetaAuthSession } from "@/features/advertising/services/meta-oauth.service";

export const GET = withErrorHandling(async () => {
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);

  const { authUrl, encryptedStateCookie } = await createMetaAuthSession(user.id, {
    ownershipType: "ahs",
    customerId: null,
  });

  const response = NextResponse.redirect(authUrl);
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
});
