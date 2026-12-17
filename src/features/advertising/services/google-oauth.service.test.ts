import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adPlatformConnections,
  auditLogs,
  customers,
  oauthStates,
  roles,
  users,
} from "@/db/schema";
import { decryptSecretWithKey } from "../utils/encryption";
import { GOOGLE_ADS_REQUIRED_SCOPE, GOOGLE_OAUTH_SCOPES } from "../constants/google.constants";
import {
  completeGoogleOAuthCallback,
  createGoogleAuthSession,
  disconnectGoogleIntegration,
  getGoogleConnectionHealth,
  getGoogleOAuthConfig,
  getValidGoogleAccessToken,
  refreshGoogleConnectionTokens,
  validateAndConsumeGoogleOAuthState,
} from "./google-oauth.service";
import { findGoogleConnection } from "../repositories/google-connection.repository";
import { getPlatformConnectionsList } from "./advertising-ui.service";

const TEST_ROLE_ID = 999033;
const TEST_USER_A = "test-google-oauth-user-a";
const TEST_USER_B = "test-google-oauth-user-b";
const TEST_CUSTOMER_1 = "test-google-oauth-cust-1";
const TEST_CUSTOMER_2 = "test-google-oauth-cust-2";
const TEST_GOOGLE_KEY =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidGoogleEnv() {
  process.env.APP_ENV = "development";
  process.env.GOOGLE_CLIENT_ID = "google-client-id-123.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "GOCSPX-test-google-client-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google/callback";
  process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = "123-456-7890";
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "";
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = TEST_GOOGLE_KEY;
}

function mockGoogleFetch(options?: {
  accessToken?: string;
  refreshToken?: string | null;
  expiresIn?: number;
  aud?: string;
  scope?: string;
  email?: string | null;
  tokenExchangeError?: { status: number; error: string };
  refreshAccessToken?: string;
  rotatedRefreshToken?: string;
  refreshError?: { status: number; error: string };
  revokeFail?: boolean;
  calls?: string[];
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    options?.calls?.push(url);

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const params = new URLSearchParams(bodyStr);
      const grantType = params.get("grant_type");

      if (grantType === "authorization_code") {
        if (options?.tokenExchangeError) {
          return new Response(
            JSON.stringify({ error: options.tokenExchangeError.error }),
            { status: options.tokenExchangeError.status }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: options?.accessToken ?? "ya29.initial_access_token",
            expires_in: options?.expiresIn ?? 3600,
            token_type: "Bearer",
            scope: options?.scope ?? GOOGLE_OAUTH_SCOPES.join(" "),
            ...(options?.refreshToken === null
              ? {}
              : { refresh_token: options?.refreshToken ?? "1//0g_initial_refresh_token" }),
          }),
          { status: 200 }
        );
      }

      if (grantType === "refresh_token") {
        if (options?.refreshError) {
          return new Response(
            JSON.stringify({ error: options.refreshError.error }),
            { status: options.refreshError.status }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: options?.refreshAccessToken ?? "ya29.refreshed_access_token",
            expires_in: options?.expiresIn ?? 3600,
            token_type: "Bearer",
            scope: options?.scope ?? GOOGLE_OAUTH_SCOPES.join(" "),
            ...(options?.rotatedRefreshToken
              ? { refresh_token: options.rotatedRefreshToken }
              : {}),
          }),
          { status: 200 }
        );
      }
    }

    if (url.startsWith("https://oauth2.googleapis.com/tokeninfo")) {
      return new Response(
        JSON.stringify({
          aud: options?.aud ?? process.env.GOOGLE_CLIENT_ID,
          sub: "google-sub-1001",
          scope: options?.scope ?? GOOGLE_OAUTH_SCOPES.join(" "),
          expires_in: options?.expiresIn ?? 3600,
          ...(options?.email === null
            ? {}
            : { email: options?.email ?? "ads-admin@ahs.example" }),
        }),
        { status: 200 }
      );
    }

    if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
      if (options?.revokeFail) {
        return new Response(JSON.stringify({ error: "server_error" }), { status: 500 });
      }
      return new Response("", { status: 200 });
    }

    return new Response(JSON.stringify({ error: "unexpected_url" }), { status: 404 });
  }) as typeof fetch;
}

describe("Phase 3.2 — Google OAuth Service, Refresh Lifecycle & Ownership Tests", () => {
  before(async () => {
    setValidGoogleEnv();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Google Role",
        code: "test_google_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    for (const [id, email] of [
      [TEST_USER_A, "google-test-a@ahs.local"],
      [TEST_USER_B, "google-test-b@ahs.local"],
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

    for (const [id, name] of [
      [TEST_CUSTOMER_1, "Google Client One"],
      [TEST_CUSTOMER_2, "Google Client Two"],
    ]) {
      await db
        .insert(customers)
        .values({
          id,
          name,
          status: "active",
          ownerId: TEST_USER_A,
        })
        .onConflictDoNothing();
    }

    // Ensure clean starting state for Google AHS & test client scopes
    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };

    await db
      .delete(auditLogs)
      .where(inArray(auditLogs.userId, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(oauthStates)
      .where(inArray(oauthStates.userId, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
    await db
      .delete(customers)
      .where(inArray(customers.id, [TEST_CUSTOMER_1, TEST_CUSTOMER_2]));
    await db
      .delete(users)
      .where(inArray(users.id, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(roles)
      .where(inArray(roles.id, [TEST_ROLE_ID]));
  });

  it("validates Google OAuth env config, normalizes MCC ID, and allows optional developer token", () => {
    setValidGoogleEnv();
    const cfg = getGoogleOAuthConfig();
    assert.equal(cfg.GOOGLE_ADS_MCC_CUSTOMER_ID, "1234567890");
    assert.equal(cfg.GOOGLE_ADS_DEVELOPER_TOKEN, undefined);

    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = "short";
    assert.throws(() => getGoogleOAuthConfig(), /not properly configured/i);
    setValidGoogleEnv();
  });

  it("builds Google OAuth authorization URL with offline access, consent prompt, and required scopes", async () => {
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });

    const parsedUrl = new URL(authUrl);
    assert.equal(parsedUrl.origin + parsedUrl.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(parsedUrl.searchParams.get("access_type"), "offline");
    assert.equal(parsedUrl.searchParams.get("prompt"), "consent");
    assert.equal(parsedUrl.searchParams.get("include_granted_scopes"), "true");
    assert.equal(parsedUrl.searchParams.get("response_type"), "code");
    assert.ok(parsedUrl.searchParams.get("scope")?.includes(GOOGLE_ADS_REQUIRED_SCOPE));
    assert.ok(parsedUrl.searchParams.get("scope")?.includes("openid"));
    assert.ok(parsedUrl.searchParams.get("scope")?.includes("email"));
    assert.ok(
      parsedUrl.searchParams
        .get("scope")
        ?.includes("https://www.googleapis.com/auth/userinfo.email")
    );

    const state = parsedUrl.searchParams.get("state");
    assert.ok(state && state.length === 64);

    // Ensure state cookie decrypts only with GOOGLE_TOKEN_ENCRYPTION_KEY
    const decryptedCookie = JSON.parse(
      decryptSecretWithKey(encryptedStateCookie, TEST_GOOGLE_KEY)
    ) as { state: string; userId: string };
    assert.equal(decryptedCookie.state, state);
    assert.equal(decryptedCookie.userId, TEST_USER_A);

    // Verify stored in oauth_states with provider = "google"
    const nonceHash = crypto.createHash("sha256").update(state, "utf8").digest("hex");
    const [row] = await db
      .select()
      .from(oauthStates)
      .where(and(eq(oauthStates.nonceHash, nonceHash), eq(oauthStates.provider, "google")))
      .limit(1);
    assert.ok(row);
    assert.equal(row.consumedAt, null);
  });

  it("rejects missing, tampered, expired, mismatched, wrong-user, and replayed OAuth states", async () => {
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state = new URL(authUrl).searchParams.get("state")!;

    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState({
          encryptedCookie: undefined,
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /Missing OAuth state/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState({
          encryptedCookie: "tampered:cookie:payload",
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /Invalid OAuth state cookie/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: state,
          currentUserId: TEST_USER_B,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /does not match the current user/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: "short",
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /OAuth state mismatch/i
    );

    // Concurrent replay test: only one succeeds
    const [r1, r2] = await Promise.allSettled([
      validateAndConsumeGoogleOAuthState({
        encryptedCookie: encryptedStateCookie,
        queryState: state,
        currentUserId: TEST_USER_A,
        expectedScope: { ownershipType: "ahs", customerId: null },
      }),
      validateAndConsumeGoogleOAuthState({
        encryptedCookie: encryptedStateCookie,
        queryState: state,
        currentUserId: TEST_USER_A,
        expectedScope: { ownershipType: "ahs", customerId: null },
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled").length;
    const rejected = [r1, r2].filter((r) => r.status === "rejected").length;
    assert.equal(fulfilled, 1);
    assert.equal(rejected, 1);

    // Expired state check
    const baseNow = Date.now();
    const expSession = await createGoogleAuthSession(
      TEST_USER_A,
      { ownershipType: "ahs", customerId: null },
      { nowFn: () => baseNow }
    );
    const expState = new URL(expSession.authUrl).searchParams.get("state")!;
    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState(
          {
            encryptedCookie: expSession.encryptedStateCookie,
            queryState: expState,
            currentUserId: TEST_USER_A,
            expectedScope: { ownershipType: "ahs", customerId: null },
          },
          { nowFn: () => baseNow + 700_000 }
        ),
      /expired/i
    );
  });

  it("rejects denied consent, invalid audience, missing adwords scope, and missing initial refresh token", async () => {
    const s1 = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state1 = new URL(s1.authUrl).searchParams.get("state")!;

    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { error: "access_denied", state: state1 },
            encryptedStateCookie: s1.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          { fetchFn: mockGoogleFetch() }
        ),
      /cancelled or denied/i
    );

    // Wrong audience
    const s2 = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state2 = new URL(s2.authUrl).searchParams.get("state")!;
    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { code: "code-aud", state: state2 },
            encryptedStateCookie: s2.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          { fetchFn: mockGoogleFetch({ aud: "different-client-id" }) }
        ),
      /audience mismatch/i
    );

    // Missing adwords scope
    const s3 = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state3 = new URL(s3.authUrl).searchParams.get("state")!;
    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { code: "code-scope", state: state3 },
            encryptedStateCookie: s3.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          { fetchFn: mockGoogleFetch({ scope: "openid email" }) }
        ),
      /adwords scope/i
    );

    // Missing refresh_token on initial connection
    const s4 = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state4 = new URL(s4.authUrl).searchParams.get("state")!;
    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { code: "code-no-refresh", state: state4 },
            encryptedStateCookie: s4.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          { fetchFn: mockGoogleFetch({ refreshToken: null }) }
        ),
      /offline refresh token/i
    );

    // Failed code exchange consumes nonce so callback cannot be replayed
    const s5 = await createGoogleAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state5 = new URL(s5.authUrl).searchParams.get("state")!;
    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { code: "bad-code", state: state5 },
            encryptedStateCookie: s5.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          {
            fetchFn: mockGoogleFetch({
              tokenExchangeError: { status: 400, error: "invalid_grant" },
            }),
          }
        )
    );
    await assert.rejects(
      () =>
        completeGoogleOAuthCallback(
          {
            rawQuery: { code: "good-code", state: state5 },
            encryptedStateCookie: s5.encryptedStateCookie,
            currentUserId: TEST_USER_A,
            ownershipScope: { ownershipType: "ahs", customerId: null },
          },
          { fetchFn: mockGoogleFetch() }
        ),
      /already been used/i
    );
  });

  it("connects, encrypts tokens with GOOGLE_TOKEN_ENCRYPTION_KEY, auto-refreshes, handles revoked consent, reconnects preserving ID & refresh token, isolates client scopes, and disconnects cleanly", async () => {
    let clock = 1_760_000_000_000;
    const nowFn = () => clock;
    const ahsScope = { ownershipType: "ahs" as const, customerId: null };

    // 1) Initial AHS connect
    const s1 = await createGoogleAuthSession(TEST_USER_A, ahsScope, { nowFn });
    const state1 = new URL(s1.authUrl).searchParams.get("state")!;
    const saved = await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "code-1", state: state1 },
        encryptedStateCookie: s1.encryptedStateCookie,
        currentUserId: TEST_USER_A,
        ownershipScope: ahsScope,
      },
      {
        nowFn,
        fetchFn: mockGoogleFetch({
          accessToken: "ya29.secret_access_1",
          refreshToken: "1//0g_secret_refresh_1",
          expiresIn: 3600,
          email: "media-buyer@ahs.example",
        }),
      }
    );

    assert.equal(saved.status, "connected");
    assert.equal(saved.platform, "google");
    assert.ok(saved.accessToken && saved.accessToken !== "ya29.secret_access_1");
    assert.ok(saved.refreshToken && saved.refreshToken !== "1//0g_secret_refresh_1");
    assert.equal(
      decryptSecretWithKey(saved.accessToken, TEST_GOOGLE_KEY),
      "ya29.secret_access_1"
    );
    assert.equal(
      decryptSecretWithKey(saved.refreshToken, TEST_GOOGLE_KEY),
      "1//0g_secret_refresh_1"
    );

    // Ensure getPlatformConnectionsList never exposes tokens and surfaces safe Google metadata
    const list = await getPlatformConnectionsList();
    const googleItem = list.find(
      (item) => item.platform === "google" && item.ownershipType === "ahs"
    );
    assert.ok(googleItem);
    assert.equal("accessToken" in googleItem, false);
    assert.equal("refreshToken" in googleItem, false);
    assert.equal(googleItem.google?.mccCustomerId, "1234567890");
    assert.equal(googleItem.google?.googleUserEmail, "media-buyer@ahs.example");
    assert.equal(googleItem.google?.hasRefreshToken, true);

    // 2) Fresh token returns cached token without HTTP call
    const freshCalls: string[] = [];
    const cachedToken = await getValidGoogleAccessToken(
      ahsScope,
      undefined,
      { nowFn: () => clock + 60_000, fetchFn: mockGoogleFetch({ calls: freshCalls }) }
    );
    assert.equal(cachedToken, "ya29.secret_access_1");
    assert.equal(freshCalls.length, 0);

    // 3) Within 5-minute refresh buffer -> automatic refresh
    clock += 56 * 60_000;
    const refreshCalls: string[] = [];
    const autoRefreshed = await getValidGoogleAccessToken(
      ahsScope,
      undefined,
      {
        nowFn,
        fetchFn: mockGoogleFetch({
          calls: refreshCalls,
          refreshAccessToken: "ya29.auto_refreshed_2",
          rotatedRefreshToken: "1//0g_rotated_refresh_2",
          expiresIn: 3600,
        }),
      }
    );
    assert.equal(autoRefreshed, "ya29.auto_refreshed_2");
    assert.equal(refreshCalls.length, 1);

    // 4) Transient 503 error during forced refresh must NOT wipe stored refresh token
    await assert.rejects(
      () =>
        refreshGoogleConnectionTokens(TEST_USER_A, ahsScope, {
          nowFn,
          fetchFn: mockGoogleFetch({
            refreshError: { status: 503, error: "temporarily_unavailable" },
          }),
        }),
      /temporarily unavailable/i
    );
    const afterTransient = await findGoogleConnection(ahsScope);
    assert.equal(afterTransient?.status, "connected");
    assert.ok(afterTransient?.refreshToken);

    // 5) Revoked consent (invalid_grant) marks connection expired
    await assert.rejects(
      () =>
        refreshGoogleConnectionTokens(TEST_USER_A, ahsScope, {
          nowFn,
          fetchFn: mockGoogleFetch({
            refreshError: { status: 400, error: "invalid_grant" },
          }),
        }),
      /revoked or expired/i
    );
    const afterRevoked = await findGoogleConnection(ahsScope);
    assert.equal(afterRevoked?.status, "expired");

    const healthExpired = await getGoogleConnectionHealth(ahsScope, { nowFn });
    assert.equal(healthExpired.healthState, "expired");

    // 6) Reconnect preserves connection ID AND preserves stored refresh token if Google omits it
    const s2 = await createGoogleAuthSession(TEST_USER_A, ahsScope, { nowFn });
    const state2 = new URL(s2.authUrl).searchParams.get("state")!;
    const reconnected = await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "code-reconnect", state: state2 },
        encryptedStateCookie: s2.encryptedStateCookie,
        currentUserId: TEST_USER_A,
        ownershipScope: ahsScope,
      },
      {
        nowFn,
        fetchFn: mockGoogleFetch({
          accessToken: "ya29.reconnected_access_3",
          refreshToken: null,
          email: null, // fallback to MCC display name
        }),
      }
    );
    assert.equal(reconnected.id, saved.id);
    assert.equal(reconnected.status, "connected");
    assert.equal(reconnected.name, "Google Ads (MCC 123-456-7890)");
    assert.equal(
      decryptSecretWithKey(reconnected.refreshToken!, TEST_GOOGLE_KEY),
      "1//0g_rotated_refresh_2"
    );

    // 7) Client-scoped Google connection stays isolated from AHS scope
    const clientScope1 = { ownershipType: "client" as const, customerId: TEST_CUSTOMER_1 };
    const sClient = await createGoogleAuthSession(TEST_USER_A, clientScope1, { nowFn });
    const stateClient = new URL(sClient.authUrl).searchParams.get("state")!;
    const clientSaved = await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "code-client", state: stateClient },
        encryptedStateCookie: sClient.encryptedStateCookie,
        currentUserId: TEST_USER_A,
        ownershipScope: clientScope1,
      },
      {
        nowFn,
        fetchFn: mockGoogleFetch({
          accessToken: "ya29.client_access",
          refreshToken: "1//0g_client_refresh",
          email: "client@example.com",
        }),
      }
    );
    assert.notEqual(clientSaved.id, saved.id);
    assert.equal((await findGoogleConnection(ahsScope))?.id, saved.id);
    assert.equal((await findGoogleConnection(clientScope1))?.id, clientSaved.id);

    // 8) Disconnect with remote revoke failure still clears local tokens cleanly
    const disconnectResult = await disconnectGoogleIntegration(TEST_USER_A, ahsScope, {
      nowFn,
      fetchFn: mockGoogleFetch({ revokeFail: true }),
    });
    assert.equal(disconnectResult.disconnected, true);
    assert.equal(disconnectResult.remoteRevoked, false);

    const afterDisconnect = await findGoogleConnection(ahsScope);
    assert.equal(afterDisconnect?.status, "disconnected");
    assert.equal(afterDisconnect?.accessToken, null);
    assert.equal(afterDisconnect?.refreshToken, null);
    assert.equal(afterDisconnect?.tokenExpiresAt, null);

    // Client connection remains connected when AHS disconnects
    assert.equal((await findGoogleConnection(clientScope1))?.status, "connected");
  });

  it("recovers initiating user from validated OAuth state when currentUserId is omitted and rejects inactive users", async () => {
    const nowFn = () => 1_700_100_000_000;
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(
      TEST_USER_A,
      { ownershipType: "ahs", customerId: null },
      { nowFn }
    );
    const state = new URL(authUrl).searchParams.get("state")!;

    globalThis.fetch = mockGoogleFetch({
      accessToken: "ya29.recovered_access",
      refreshToken: "1//0g_recovered_refresh",
      email: "recovered@ahs.example",
    });

    const saved = await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "code-recovered", state },
        encryptedStateCookie,
        currentUserId: undefined,
        ownershipScope: { ownershipType: "ahs", customerId: null },
      },
      { nowFn }
    );

    assert.equal(saved.connectedById, TEST_USER_A);
    assert.equal(decryptSecretWithKey(saved.accessToken!, TEST_GOOGLE_KEY), "ya29.recovered_access");
    assert.equal(
      decryptSecretWithKey(saved.refreshToken!, TEST_GOOGLE_KEY),
      "1//0g_recovered_refresh"
    );

    // Inactive user rejection
    await db
      .update(users)
      .set({ status: "inactive" })
      .where(eq(users.id, TEST_USER_B));

    const inactiveSession = await createGoogleAuthSession(
      TEST_USER_B,
      { ownershipType: "ahs", customerId: null },
      { nowFn }
    );
    const inactiveState = new URL(inactiveSession.authUrl).searchParams.get("state")!;

    await assert.rejects(
      () =>
        validateAndConsumeGoogleOAuthState(
          {
            encryptedCookie: inactiveSession.encryptedStateCookie,
            queryState: inactiveState,
            currentUserId: undefined,
            expectedScope: { ownershipType: "ahs", customerId: null },
          },
          { nowFn }
        ),
      /not active/i
    );

    await db
      .update(users)
      .set({ status: "active" })
      .where(eq(users.id, TEST_USER_B));
  });
});
