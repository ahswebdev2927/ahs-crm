import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformConnections, customers, oauthStates, roles, users } from "@/db/schema";
import { decryptSecret } from "../utils/encryption";
import { META_CONFIGURED_SCOPES } from "../constants/meta.constants";
import { metaOwnershipScopeSchema } from "../schemas/meta-oauth.schema";
import {
  buildAppSecretProof,
  completeMetaOAuthCallback,
  createMetaAuthSession,
  disconnectMetaIntegration,
  getMetaOAuthConfig,
  validateAndConsumeMetaOAuthState,
  validateStoredMetaConnection,
} from "./meta-oauth.service";
import { findMetaConnection } from "../repositories/meta-connection.repository";

const TEST_USER_A = "test-meta-oauth-user-a";
const TEST_USER_B = "test-meta-oauth-user-b";
const TEST_ROLE_ID = 999001;
const TEST_CUSTOMER_1 = "test-meta-oauth-cust-1";
const TEST_CUSTOMER_2 = "test-meta-oauth-cust-2";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidMetaEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = "test_meta_app_secret_value_123456";
  process.env.META_GRAPH_API_VERSION = "v27.0";
  process.env.META_REDIRECT_URI = "http://localhost:3000/api/integrations/meta/callback";
  process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID = "999888777666";
  process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

function mockMetaGraphSuccess(overrides?: {
  appId?: string;
  isValid?: boolean;
  scopes?: string[];
  expiresAt?: number;
}) {
  const futureEpoch = Math.floor(Date.now() / 1000) + 60 * 24 * 3600;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);

    if (url.includes("/oauth/access_token") && url.includes("grant_type=fb_exchange_token")) {
      return new Response(
        JSON.stringify({
          access_token: "long_lived_user_token_xyz",
          token_type: "bearer",
          expires_in: 5184000,
        }),
        { status: 200 }
      );
    }

    if (url.includes("/oauth/access_token")) {
      return new Response(
        JSON.stringify({
          access_token: "short_lived_user_token_abc",
          token_type: "bearer",
          expires_in: 3600,
        }),
        { status: 200 }
      );
    }

    if (url.includes("/debug_token")) {
      return new Response(
        JSON.stringify({
          data: {
            app_id: overrides?.appId ?? "111222333444",
            is_valid: overrides?.isValid ?? true,
            expires_at: overrides?.expiresAt ?? futureEpoch,
            data_access_expires_at: futureEpoch + 30 * 24 * 3600,
            scopes: overrides?.scopes ?? [...META_CONFIGURED_SCOPES],
            user_id: "meta-user-99",
          },
        }),
        { status: 200 }
      );
    }

    if (url.includes("/me")) {
      return new Response(
        JSON.stringify({ id: "meta-user-99", name: "AHS Test Admin" }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ error: { message: "Unexpected URL" } }), { status: 404 });
  }) as typeof fetch;
}

describe("Phase 2.2 — Meta OAuth Service & Ownership Tests", () => {
  before(async () => {
    setValidMetaEnv();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Meta Role",
        code: "test_meta_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    for (const [id, email] of [
      [TEST_USER_A, "meta-test-a@ahs.local"],
      [TEST_USER_B, "meta-test-b@ahs.local"],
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
      [TEST_CUSTOMER_1, "Client One"],
      [TEST_CUSTOMER_2, "Client Two"],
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
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };

    await db
      .delete(oauthStates)
      .where(inArray(oauthStates.userId, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.connectedById, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(customers)
      .where(inArray(customers.id, [TEST_CUSTOMER_1, TEST_CUSTOMER_2]));
    await db.delete(users).where(inArray(users.id, [TEST_USER_A, TEST_USER_B]));
    await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
  });

  it("validates ENCRYPTION_KEY and rejects missing/short key", () => {
    setValidMetaEnv();
    const valid = getMetaOAuthConfig();
    assert.equal(valid.META_APP_ID, "111222333444");

    process.env.ENCRYPTION_KEY = "too_short";
    assert.throws(() => getMetaOAuthConfig(), /not properly configured/i);
    setValidMetaEnv();
  });

  it("enforces ownership scope invariant in Zod schema", () => {
    assert.throws(() =>
      metaOwnershipScopeSchema.parse({ ownershipType: "ahs", customerId: TEST_CUSTOMER_1 })
    );
    assert.throws(() =>
      metaOwnershipScopeSchema.parse({ ownershipType: "client", customerId: null })
    );
    const ok = metaOwnershipScopeSchema.parse({ ownershipType: "ahs", customerId: null });
    assert.equal(ok.ownershipType, "ahs");
  });

  it("builds Login for Business OAuth URL with config_id and without scope", async () => {
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });

    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get("config_id"), "999888777666");
    assert.equal(parsed.searchParams.get("override_default_response_type"), "true");
    assert.equal(parsed.searchParams.get("scope"), null);
    assert.ok(encryptedStateCookie.length > 0);
  });

  it("rejects missing, tampered, mismatched, and different-user OAuth states", async () => {
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state = new URL(authUrl).searchParams.get("state")!;

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: undefined,
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /Missing OAuth state/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: "tampered_cookie_value",
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /Invalid OAuth state/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: "wrong_state_value",
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /OAuth state mismatch/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: state,
          currentUserId: TEST_USER_B,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /does not match the current user/i
    );

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "client", customerId: TEST_CUSTOMER_1 },
        }),
      /ownership scope/i
    );
  });

  it("rejects expired OAuth state and prevents concurrent/replay nonce consumption", async () => {
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state = new URL(authUrl).searchParams.get("state")!;

    // Concurrent callback attempts: only one may consume the nonce
    const results = await Promise.allSettled([
      validateAndConsumeMetaOAuthState({
        encryptedCookie: encryptedStateCookie,
        queryState: state,
        currentUserId: TEST_USER_A,
        expectedScope: { ownershipType: "ahs", customerId: null },
      }),
      validateAndConsumeMetaOAuthState({
        encryptedCookie: encryptedStateCookie,
        queryState: state,
        currentUserId: TEST_USER_A,
        expectedScope: { ownershipType: "ahs", customerId: null },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);

    // Replay after consumption must also fail
    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: encryptedStateCookie,
          queryState: state,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /already been used or expired/i
    );

    // Expired state row in DB
    const expiredNonce = crypto.randomBytes(32).toString("hex");
    const expiredHash = crypto.createHash("sha256").update(expiredNonce).digest("hex");
    await db.insert(oauthStates).values({
      id: crypto.randomUUID(),
      provider: "meta",
      nonceHash: expiredHash,
      userId: TEST_USER_A,
      customerId: null,
      expiresAt: Date.now() - 10_000,
      consumedAt: null,
      createdAt: Date.now() - 20_000,
    });

    const { encryptSecret } = await import("../utils/encryption");
    const expiredCookie = encryptSecret(
      JSON.stringify({
        state: expiredNonce,
        userId: TEST_USER_A,
        ownershipType: "ahs",
        customerId: null,
        expiresAt: Date.now() - 10_000,
      })
    );

    await assert.rejects(
      () =>
        validateAndConsumeMetaOAuthState({
          encryptedCookie: expiredCookie,
          queryState: expiredNonce,
          currentUserId: TEST_USER_A,
          expectedScope: { ownershipType: "ahs", customerId: null },
        }),
      /expired/i
    );
  });

  it("computes appsecret_proof deterministically", () => {
    const proof = buildAppSecretProof("my_token", "my_secret");
    const expected = crypto.createHmac("sha256", "my_secret").update("my_token").digest("hex");
    assert.equal(proof, expected);
  });

  it("rejects authorization denial and failed token exchange (nonce consumed)", async () => {
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state = new URL(authUrl).searchParams.get("state")!;

    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { error: "access_denied", error_reason: "user_denied" },
          encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      /cancelled or denied/i
    );

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "Invalid code" } }), {
        status: 400,
      })) as typeof fetch;

    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { code: "bad_code", state },
          encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      /Meta API request failed/i
    );

    // Nonce was already consumed before exchange, so retrying same callback must reject
    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { code: "bad_code", state },
          encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      /already been used or expired/i
    );
  });

  it("rejects invalid App ID and missing required permissions", async () => {
    const session1 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state1 = new URL(session1.authUrl).searchParams.get("state")!;
    mockMetaGraphSuccess({ appId: "wrong_app_id" });

    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { code: "valid_code", state: state1 },
          encryptedStateCookie: session1.encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      /App ID mismatch/i
    );

    const session2 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const state2 = new URL(session2.authUrl).searchParams.get("state")!;
    mockMetaGraphSuccess({ scopes: ["pages_show_list"] }); // missing leads_retrieval etc.

    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { code: "valid_code", state: state2 },
          encryptedStateCookie: session2.encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      /Missing required Meta permissions/i
    );
  });

  it("connects, encrypts token, reconnects preserving ID, isolates client scopes, and disconnects cleanly", async () => {
    mockMetaGraphSuccess();

    // 1. First AHS connection
    const s1 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const saved1 = await completeMetaOAuthCallback({
      rawQuery: { code: "code_1", state: new URL(s1.authUrl).searchParams.get("state")! },
      encryptedStateCookie: s1.encryptedStateCookie,
      currentUserId: TEST_USER_A,
      ownershipScope: { ownershipType: "ahs", customerId: null },
    });

    assert.equal(saved1.status, "connected");
    assert.equal(saved1.ownershipType, "ahs");
    assert.equal(saved1.customerId, null);
    assert.ok(saved1.accessToken && saved1.accessToken !== "long_lived_user_token_xyz");
    assert.equal(decryptSecret(saved1.accessToken!), "long_lived_user_token_xyz");

    // 2. Reconnect AHS preserves connection ID
    const s2 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const saved2 = await completeMetaOAuthCallback({
      rawQuery: { code: "code_2", state: new URL(s2.authUrl).searchParams.get("state")! },
      encryptedStateCookie: s2.encryptedStateCookie,
      currentUserId: TEST_USER_A,
      ownershipScope: { ownershipType: "ahs", customerId: null },
    });
    assert.equal(saved2.id, saved1.id);

    // 3. Client-owned Meta connections for Customer 1 and Customer 2 remain isolated
    const c1Session = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });
    const c1Saved = await completeMetaOAuthCallback({
      rawQuery: { code: "code_c1", state: new URL(c1Session.authUrl).searchParams.get("state")! },
      encryptedStateCookie: c1Session.encryptedStateCookie,
      currentUserId: TEST_USER_A,
      ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER_1 },
    });

    const c2Session = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_2,
    });
    const c2Saved = await completeMetaOAuthCallback({
      rawQuery: { code: "code_c2", state: new URL(c2Session.authUrl).searchParams.get("state")! },
      encryptedStateCookie: c2Session.encryptedStateCookie,
      currentUserId: TEST_USER_A,
      ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
    });

    assert.notEqual(c1Saved.id, saved1.id);
    assert.notEqual(c2Saved.id, c1Saved.id);

    // 4. DB CHECK constraint rejects invalid ownership pairs
    await assert.rejects(() =>
      db.insert(adPlatformConnections).values({
        id: crypto.randomUUID(),
        platform: "meta",
        ownershipType: "client",
        customerId: null,
        name: "Invalid Client Row",
        status: "connected",
        accessToken: null,
        connectedById: TEST_USER_A,
      })
    );

    // 5. Partial unique index prevents duplicate AHS Meta row
    await assert.rejects(() =>
      db.insert(adPlatformConnections).values({
        id: crypto.randomUUID(),
        platform: "meta",
        ownershipType: "ahs",
        customerId: null,
        name: "Duplicate AHS Row",
        status: "connected",
        accessToken: null,
        connectedById: TEST_USER_A,
      })
    );

    // 6. Validate stored connection marks expired when token is invalid
    mockMetaGraphSuccess({ isValid: false });
    const checked = await validateStoredMetaConnection({ ownershipType: "ahs", customerId: null });
    assert.equal(checked?.status, "expired");

    // 7. Disconnect clears credentials to NULL and leaves Client 1 intact
    await disconnectMetaIntegration(TEST_USER_A, { ownershipType: "ahs", customerId: null });
    const afterDisconnect = await findMetaConnection({ ownershipType: "ahs", customerId: null });
    assert.equal(afterDisconnect?.status, "disconnected");
    assert.equal(afterDisconnect?.accessToken, null);
    assert.equal(afterDisconnect?.refreshToken, null);
    assert.equal(afterDisconnect?.tokenExpiresAt, null);

    const client1StillConnected = await findMetaConnection({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });
    assert.equal(client1StillConnected?.status, "connected");
  });

  it("preserves existing Meta connection when reconnect callback hits META_GRAPH_API_RATE_LIMITED", async () => {
    mockMetaGraphSuccess();

    const s1 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    const initial = await completeMetaOAuthCallback({
      rawQuery: { code: "code_initial", state: new URL(s1.authUrl).searchParams.get("state")! },
      encryptedStateCookie: s1.encryptedStateCookie,
      currentUserId: TEST_USER_A,
      ownershipScope: { ownershipType: "ahs", customerId: null },
    });
    assert.equal(initial.status, "connected");

    // Reconnect attempt hits rate limit during /debug_token
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth/access_token")) {
        return new Response(
          JSON.stringify({ access_token: "token_new", token_type: "bearer", expires_in: 5184000 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.pathname.endsWith("/debug_token")) {
        return new Response(
          JSON.stringify({ error: { code: 17, message: "User request limit reached" } }),
          {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "60" },
          }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const s2 = await createMetaAuthSession(TEST_USER_A, {
      ownershipType: "ahs",
      customerId: null,
    });
    await assert.rejects(
      () =>
        completeMetaOAuthCallback({
          rawQuery: { code: "code_retry", state: new URL(s2.authUrl).searchParams.get("state")! },
          encryptedStateCookie: s2.encryptedStateCookie,
          currentUserId: TEST_USER_A,
          ownershipScope: { ownershipType: "ahs", customerId: null },
        }),
      (err: { errorCode?: string }) => err.errorCode === "META_GRAPH_API_RATE_LIMITED"
    );

    const preserved = await findMetaConnection({ ownershipType: "ahs", customerId: null });
    assert.equal(preserved?.id, initial.id);
    assert.equal(preserved?.status, "connected");
    assert.equal(decryptSecret(preserved!.accessToken!), "long_lived_user_token_xyz");
  });
});
