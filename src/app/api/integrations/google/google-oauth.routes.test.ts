import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  adPlatformConnections,
  auditLogs,
  oauthStates,
  roles,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_SCOPES,
  GOOGLE_OAUTH_STATE_COOKIE,
} from "@/features/advertising/constants/google.constants";
import { createGoogleAuthSession } from "@/features/advertising/services/google-oauth.service";
import { findGoogleConnection } from "@/features/advertising/repositories/google-connection.repository";
import { decryptSecretWithKey } from "@/features/advertising/utils/encryption";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { GET as connectGet } from "@/app/api/integrations/google/connect/route";
import { GET as callbackGet } from "@/app/api/integrations/google/callback/route";
import { POST as disconnectPost } from "@/app/api/integrations/google/disconnect/route";
import { GET as healthGet } from "@/app/api/integrations/google/health/route";
import { POST as refreshPost } from "@/app/api/integrations/google/refresh/route";
import { proxy } from "@/proxy";

const TEST_ROLE_ID = 999034;
const TEST_ADMIN_USER = "test-google-route-admin";
const TEST_OTHER_USER = "test-google-route-other";
const TEST_GOOGLE_KEY =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidGoogleEnv() {
  process.env.APP_ENV = "development";
  process.env.GOOGLE_CLIENT_ID = "google-client-id-route-test.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "GOCSPX-route-test-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google/callback";
  process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = "123-456-7890";
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "";
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = TEST_GOOGLE_KEY;
}

function mockGoogleFetch(options?: {
  accessToken?: string;
  refreshToken?: string | null;
  tokenExchangeError?: { status: number; error: string };
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const params = new URLSearchParams(bodyStr);
      if (params.get("grant_type") === "authorization_code") {
        if (options?.tokenExchangeError) {
          return new Response(
            JSON.stringify({ error: options.tokenExchangeError.error }),
            { status: options.tokenExchangeError.status }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: options?.accessToken ?? "ya29.route_access_token",
            expires_in: 3600,
            token_type: "Bearer",
            scope: GOOGLE_OAUTH_SCOPES.join(" "),
            ...(options?.refreshToken === null
              ? {}
              : { refresh_token: options?.refreshToken ?? "1//0g_route_refresh_token" }),
          }),
          { status: 200 }
        );
      }
    }

    if (url.startsWith("https://oauth2.googleapis.com/tokeninfo")) {
      return new Response(
        JSON.stringify({
          aud: process.env.GOOGLE_CLIENT_ID,
          sub: "google-sub-route-1",
          scope: GOOGLE_OAUTH_SCOPES.join(" "),
          expires_in: 3600,
          email: "superadmin@ahs.example",
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ error: "unexpected_url" }), { status: 404 });
  }) as typeof fetch;
}

function makeMockUser(roleCode: string, permissions: string[]): AuthenticatedUserPayload {
  return {
    id: `test-user-${roleCode}`,
    name: `Test ${roleCode}`,
    email: `${roleCode}@test.invalid`,
    role: { name: roleCode, code: roleCode },
    permissions,
  };
}

describe("Phase 3.2 — Google OAuth API Routes & Security", () => {
  before(async () => {
    setValidGoogleEnv();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Google Route Role",
        code: "test_google_route_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    for (const [id, email] of [
      [TEST_ADMIN_USER, "google-route-admin@ahs.local"],
      [TEST_OTHER_USER, "google-route-other@ahs.local"],
    ]) {
      await db
        .insert(users)
        .values({
          id,
          name: `User ${id}`,
          email,
          passwordHash: "hash",
          roleId: TEST_ROLE_ID,
          status: "active",
        })
        .onConflictDoNothing();
    }

    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };

    await db
      .delete(auditLogs)
      .where(inArray(auditLogs.userId, [TEST_ADMIN_USER, TEST_OTHER_USER]));
    await db
      .delete(oauthStates)
      .where(inArray(oauthStates.userId, [TEST_ADMIN_USER, TEST_OTHER_USER]));
    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
    await db
      .delete(users)
      .where(inArray(users.id, [TEST_ADMIN_USER, TEST_OTHER_USER]));
    await db.delete(roles).where(inArray(roles.id, [TEST_ROLE_ID]));
  });

  it("rejects unauthenticated requests to protected Google OAuth endpoints with 401 while allowing callback through proxy", async () => {
    const connectReq = new NextRequest("http://localhost:3000/api/integrations/google/connect");
    const connectRes = await connectGet(connectReq, { params: Promise.resolve({}) });
    assert.equal(connectRes.status, 401);

    const disconnectReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/disconnect",
      { method: "POST" }
    );
    const disconnectRes = await disconnectPost(disconnectReq, {
      params: Promise.resolve({}),
    });
    assert.equal(disconnectRes.status, 401);

    const healthReq = new NextRequest("http://localhost:3000/api/integrations/google/health");
    const healthRes = await healthGet(healthReq, { params: Promise.resolve({}) });
    assert.equal(healthRes.status, 401);

    const refreshReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/refresh",
      { method: "POST" }
    );
    const refreshRes = await refreshPost(refreshReq, { params: Promise.resolve({}) });
    assert.equal(refreshRes.status, 401);

    // Non-SuperAdmin users cannot initiate Google OAuth
    const salesRep = makeMockUser("inside_sales", ["leads:view"]);
    assert.throws(
      () => assertUserPermission(salesRep, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    // Proxy allows GET /api/integrations/google/callback without session_token
    const proxyCallbackReq = new NextRequest(
      `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=abc&state=def`
    );
    const proxyCallbackRes = await proxy(proxyCallbackReq);
    assert.equal(proxyCallbackRes.status, 200);
  });

  it("blocks cross-origin CSRF POST attempts to Google disconnect and refresh in proxy", async () => {
    for (const path of [
      "/api/integrations/google/disconnect",
      "/api/integrations/google/refresh",
    ]) {
      const req = new NextRequest(`http://localhost:3000${path}`, {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "https://evil.example",
          cookie: "session_token=fake.jwt.token",
        },
      });
      const res = await proxy(req);
      assert.equal(res.status, 403);
    }
  });

  it("completes GET /api/integrations/google/callback without session_token, validates OAuth state, persists encrypted tokens, and preserves refresh token on reconnect", async () => {
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(TEST_ADMIN_USER, {
      ownershipType: "ahs",
      customerId: null,
    });
    const parsedAuthUrl = new URL(authUrl);
    const state = parsedAuthUrl.searchParams.get("state")!;
    assert.equal(parsedAuthUrl.searchParams.get("access_type"), "offline");
    for (const scope of [
      "openid",
      "email",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/adwords",
    ]) {
      assert.ok(parsedAuthUrl.searchParams.get("scope")?.includes(scope));
    }

    globalThis.fetch = mockGoogleFetch({
      accessToken: "ya29.initial_route_token",
      refreshToken: "1//0g_initial_route_refresh",
    });

    // Injecting userId / ownershipType / customerId in query params must be ignored
    const callbackReq = new NextRequest(
      `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=auth-code-1&state=${state}&userId=${TEST_OTHER_USER}&ownershipType=client&customerId=evil`,
      {
        headers: {
          cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(encryptedStateCookie)}`,
        },
      }
    );

    const callbackRes = await callbackGet(callbackReq, { params: Promise.resolve({}) });
    assert.equal(callbackRes.status, 307);
    assert.equal(
      callbackRes.headers.get("location"),
      "/advertising/integrations?google=connected"
    );
    assert.ok(callbackRes.headers.get("set-cookie")?.includes(`${GOOGLE_OAUTH_STATE_COOKIE}=;`));

    const saved = await findGoogleConnection({ ownershipType: "ahs", customerId: null });
    assert.ok(saved);
    assert.equal(saved.status, "connected");
    assert.equal(saved.connectedById, TEST_ADMIN_USER);
    assert.equal(
      decryptSecretWithKey(saved.accessToken!, TEST_GOOGLE_KEY),
      "ya29.initial_route_token"
    );
    assert.equal(
      decryptSecretWithKey(saved.refreshToken!, TEST_GOOGLE_KEY),
      "1//0g_initial_route_refresh"
    );

    // Replaying the same state must be rejected
    const replayRes = await callbackGet(callbackReq, { params: Promise.resolve({}) });
    assert.equal(replayRes.status, 307);
    assert.equal(
      replayRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_STATE_REPLAY"
    );

    // Reconnection without a new refresh_token preserves the existing encrypted refresh token
    const reconnectSession = await createGoogleAuthSession(TEST_ADMIN_USER, {
      ownershipType: "ahs",
      customerId: null,
    });
    const reconnectState = new URL(reconnectSession.authUrl).searchParams.get("state")!;
    globalThis.fetch = mockGoogleFetch({
      accessToken: "ya29.reconnected_route_token",
      refreshToken: null,
    });

    const reconnectReq = new NextRequest(
      `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=auth-code-2&state=${reconnectState}`,
      {
        headers: {
          cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(reconnectSession.encryptedStateCookie)}`,
        },
      }
    );
    const reconnectRes = await callbackGet(reconnectReq, { params: Promise.resolve({}) });
    assert.equal(reconnectRes.status, 307);
    assert.equal(
      reconnectRes.headers.get("location"),
      "/advertising/integrations?google=connected"
    );

    const reconnected = await findGoogleConnection({ ownershipType: "ahs", customerId: null });
    assert.ok(reconnected);
    assert.equal(
      decryptSecretWithKey(reconnected.accessToken!, TEST_GOOGLE_KEY),
      "ya29.reconnected_route_token"
    );
    assert.equal(
      decryptSecretWithKey(reconnected.refreshToken!, TEST_GOOGLE_KEY),
      "1//0g_initial_route_refresh"
    );
  });

  it("rejects missing, invalid, mismatched, and expired states and prevents partial records on failed token exchange", async () => {
    // Missing state and cookie
    const missingRes = await callbackGet(
      new NextRequest(`http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=abc`),
      { params: Promise.resolve({}) }
    );
    assert.equal(missingRes.status, 307);
    assert.equal(
      missingRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_STATE_MISSING"
    );

    // Invalid cookie
    const invalidCookieRes = await callbackGet(
      new NextRequest(`http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=abc&state=xyz`, {
        headers: { cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=tampered` },
      }),
      { params: Promise.resolve({}) }
    );
    assert.equal(invalidCookieRes.status, 307);
    assert.equal(
      invalidCookieRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_STATE_INVALID"
    );

    // Mismatched state
    const session1 = await createGoogleAuthSession(TEST_ADMIN_USER, {
      ownershipType: "ahs",
      customerId: null,
    });
    const mismatchRes = await callbackGet(
      new NextRequest(
        `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=abc&state=wrong-state-value`,
        {
          headers: {
            cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(session1.encryptedStateCookie)}`,
          },
        }
      ),
      { params: Promise.resolve({}) }
    );
    assert.equal(mismatchRes.status, 307);
    assert.equal(
      mismatchRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_STATE_MISMATCH"
    );

    // Expired state
    const expiredSession = await createGoogleAuthSession(
      TEST_ADMIN_USER,
      { ownershipType: "ahs", customerId: null },
      { nowFn: () => Date.now() - 20 * 60 * 1000 }
    );
    const expiredState = new URL(expiredSession.authUrl).searchParams.get("state")!;
    const expiredRes = await callbackGet(
      new NextRequest(
        `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=abc&state=${expiredState}`,
        {
          headers: {
            cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(expiredSession.encryptedStateCookie)}`,
          },
        }
      ),
      { params: Promise.resolve({}) }
    );
    assert.equal(expiredRes.status, 307);
    assert.equal(
      expiredRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_STATE_EXPIRED"
    );

    // Failed token exchange must not create partially connected records
    await db
      .delete(adPlatformConnections)
      .where(and(eq(adPlatformConnections.platform, "google")));

    const failedExchangeSession = await createGoogleAuthSession(TEST_ADMIN_USER, {
      ownershipType: "ahs",
      customerId: null,
    });
    const failedExchangeState = new URL(failedExchangeSession.authUrl).searchParams.get("state")!;
    globalThis.fetch = mockGoogleFetch({
      tokenExchangeError: { status: 400, error: "invalid_grant" },
    });

    const failedExchangeRes = await callbackGet(
      new NextRequest(
        `http://localhost:3000${GOOGLE_OAUTH_CALLBACK_PATH}?code=bad-code&state=${failedExchangeState}`,
        {
          headers: {
            cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(failedExchangeSession.encryptedStateCookie)}`,
          },
        }
      ),
      { params: Promise.resolve({}) }
    );
    assert.equal(failedExchangeRes.status, 307);
    assert.equal(
      failedExchangeRes.headers.get("location"),
      "/advertising/integrations?google=error&reason=GOOGLE_CONSENT_REVOKED"
    );

    const noPartialConnection = await findGoogleConnection({
      ownershipType: "ahs",
      customerId: null,
    });
    assert.equal(noPartialConnection, null);
  });
});
