import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adPlatformAccounts,
  adPlatformConnections,
  customers,
  roles,
  users,
} from "@/db/schema";
import { decryptSecret, encryptSecret } from "../utils/encryption";
import { META_CONFIGURED_SCOPES } from "../constants/meta.constants";
import {
  buildAppSecretProof,
  fetchMetaGraphPaginated,
} from "../providers/meta/meta-graph.client";
import { metaGraphPageSchema } from "../schemas/meta-discovery.schema";
import { upsertMetaConnection } from "../repositories/meta-connection.repository";
import { disconnectMetaIntegration } from "./meta-oauth.service";
import {
  discoverMetaAssets,
  saveSelectedMetaAssets,
} from "./meta-discovery.service";

const TEST_ROLE_ID = 999002;
const TEST_USER_ID = "test-meta-disc-user-1";
const TEST_CUSTOMER_1 = "test-meta-disc-cust-1";
const TEST_CUSTOMER_2 = "test-meta-disc-cust-2";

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

async function seedScopedConnection(
  customerId: string,
  grantedScopes: string[] = [...META_CONFIGURED_SCOPES]
) {
  const encryptedAccessToken = encryptSecret("user_access_token_test_123");
  assert.ok(encryptedAccessToken);

  return await upsertMetaConnection({
    ownershipScope: { ownershipType: "client", customerId },
    name: `Meta Test (${customerId})`,
    encryptedAccessToken,
    tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    metadataJson: JSON.stringify({
      ownershipType: "client",
      metaUserId: "meta-user-disc-1",
      metaUserName: "AHS Test Admin",
      grantedScopes,
      dataAccessExpiresAt: Date.now() + 60 * 24 * 3600 * 1000,
      tokenType: "long_lived_user",
    }),
    connectedById: TEST_USER_ID,
  });
}

async function cleanupFixtures() {
  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(inArray(adPlatformConnections.customerId, [TEST_CUSTOMER_1, TEST_CUSTOMER_2]));

  const connIds = conns.map((c) => c.id);
  if (connIds.length > 0) {
    await db
      .delete(adPlatformAccounts)
      .where(inArray(adPlatformAccounts.connectionId, connIds));
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.id, connIds));
  }
}

describe("Phase 2.3 — Meta Business, Page & Ad Account Discovery", () => {
  before(async () => {
    setValidMetaEnv();
    await cleanupFixtures();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Meta Discovery Role",
        code: "test_meta_disc_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: "Meta Discovery Tester",
        email: "meta-disc-tester@ahs.local",
        passwordHash: "not-used",
        roleId: TEST_ROLE_ID,
        status: "active",
      })
      .onConflictDoNothing();

    for (const custId of [TEST_CUSTOMER_1, TEST_CUSTOMER_2]) {
      await db
        .insert(customers)
        .values({
          id: custId,
          name: `Test Customer ${custId}`,
          status: "active",
          ownerId: TEST_USER_ID,
        })
        .onConflictDoNothing();
    }
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
    await cleanupFixtures();
    await db.delete(customers).where(inArray(customers.id, [TEST_CUSTOMER_1, TEST_CUSTOMER_2]));
    await db.delete(users).where(eq(users.id, TEST_USER_ID));
    await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
  });

  it("skips /me/businesses when business_management is absent, verifies appsecret_proof, and separates Page readiness vs Lead Ads eligibility", async () => {
    await seedScopedConnection(TEST_CUSTOMER_1, [...META_CONFIGURED_SCOPES]);
    let businessesCalled = false;
    const expectedProof = buildAppSecretProof(
      "user_access_token_test_123",
      process.env.META_APP_SECRET!
    );

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("appsecret_proof"), expectedProof);

      if (url.pathname.endsWith("/me/businesses")) {
        businessesCalled = true;
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }

      if (url.pathname.endsWith("/me/accounts")) {
        assert.equal(url.searchParams.get("fields")?.includes("business"), false);
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "page_eligible_1",
                name: "AHS Official Page",
                category: "Home Improvement",
                access_token: "page_token_secret_1",
                tasks: ["MANAGE", "ADVERTISE", "CREATE_CONTENT"],
              },
              {
                id: "page_partial_2",
                name: "AHS Support Page",
                category: "Local Business",
                access_token: "page_token_secret_2",
                tasks: ["MANAGE"], // Missing ADVERTISE
              },
              {
                id: "page_notoken_3",
                name: "Unlicensed Page",
                tasks: ["MANAGE", "ADVERTISE"],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.pathname.endsWith("/me/adaccounts")) {
        assert.equal(url.searchParams.get("fields")?.includes("business"), false);
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "act_1001",
                account_id: "1001",
                name: "AHS Main Ad Account",
                currency: "INR",
                timezone_name: "Asia/Kolkata",
                account_status: 1,
                user_tasks: ["ADVERTISE", "ANALYZE"],
              },
              {
                id: "act_1002",
                account_id: "1002",
                name: "Disabled Old Account",
                currency: "INR",
                timezone_name: "Asia/Kolkata",
                account_status: 2,
                disable_reason: 1,
                user_tasks: ["ANALYZE"],
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const result = await discoverMetaAssets({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });

    assert.equal(businessesCalled, false);
    assert.equal(result.businessDiscoveryMode, "derived");
    assert.equal(result.discoveryComplete, true);
    assert.equal(result.canSaveSelection, true);
    assert.deepEqual(result.businesses, []);

    // Ensure no Page Access Token ever leaks in discovery DTO
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("page_token_secret_1"), false);
    assert.equal(serialized.includes("page_token_secret_2"), false);

    const eligiblePage = result.pages.find((p) => p.externalId === "page_eligible_1");
    assert.equal(eligiblePage?.generalReady, true);
    assert.equal(eligiblePage?.leadAdsEligible, true);

    const partialPage = result.pages.find((p) => p.externalId === "page_partial_2");
    assert.equal(partialPage?.generalReady, true);
    assert.equal(partialPage?.leadAdsEligible, false);
    assert.match(partialPage?.leadAdsEligibilityReason ?? "", /ADVERTISE/);

    const noTokenPage = result.pages.find((p) => p.externalId === "page_notoken_3");
    assert.equal(noTokenPage?.generalReady, false);
    assert.equal(noTokenPage?.leadAdsEligible, false);

    const activeAcct = result.adAccounts.find((a) => a.externalId === "act_1001");
    assert.equal(activeAcct?.generalReady, true);
    const disabledAcct = result.adAccounts.find((a) => a.externalId === "act_1002");
    assert.equal(disabledAcct?.generalReady, false);
  });

  it("handles partial Meta Graph API failure safely and blocks saving", async () => {
    await seedScopedConnection(TEST_CUSTOMER_1, [...META_CONFIGURED_SCOPES]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "page_eligible_1",
                name: "AHS Official Page",
                access_token: "page_token_secret_1",
                tasks: ["MANAGE", "ADVERTISE"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/me/adaccounts")) {
        return new Response(
          JSON.stringify({ error: { message: "Temporary Graph API error", code: 2 } }),
          { status: 500 }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const discovery = await discoverMetaAssets({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });

    assert.equal(discovery.sources.pages.ok, true);
    assert.equal(discovery.pages.length, 1);
    assert.equal(discovery.sources.adAccounts.ok, false);
    assert.equal(discovery.discoveryComplete, false);
    assert.equal(discovery.canSaveSelection, false);

    await assert.rejects(
      () =>
        saveSelectedMetaAssets(
          TEST_USER_ID,
          { ownershipType: "client", customerId: TEST_CUSTOMER_1 },
          {
            selectedPageIds: ["page_eligible_1"],
            selectedAdAccountIds: [],
            expectedRevision: discovery.revision,
          }
        ),
      (err: { errorCode?: string; statusCode?: number }) =>
        err.errorCode === "META_DISCOVERY_INCOMPLETE" && err.statusCode === 409
    );
  });

  it("detects pagination truncation at maxPages", async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          data: [{ id: "p_1", name: "Page 1", tasks: ["MANAGE"] }],
          paging: {
            cursors: { after: "cursor_next" },
            next: "https://graph.facebook.com/v27.0/me/accounts?after=cursor_next",
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const paginated = await fetchMetaGraphPaginated(
      {
        graphApiVersion: "v27.0",
        path: "/me/accounts",
        accessToken: "user_access_token_test_123",
        appSecret: process.env.META_APP_SECRET!,
        operation: "test_pagination",
        maxPages: 2,
      },
      metaGraphPageSchema
    );

    assert.equal(paginated.pagesFetched, 2);
    assert.equal(paginated.truncated, true);
    assert.equal(paginated.items.length, 2);
  });

  it("persists encrypted Page tokens, rejects non-eligible assets, enforces optimistic concurrency, and cleans up on deselect & disconnect", async () => {
    const conn = await seedScopedConnection(TEST_CUSTOMER_2, [...META_CONFIGURED_SCOPES]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "page_eligible_1",
                name: "AHS Official Page",
                category: "Home Improvement",
                access_token: "page_token_secret_1",
                tasks: ["MANAGE", "ADVERTISE"],
                business: { id: "biz_1", name: "AHS Business" },
              },
              {
                id: "page_partial_2",
                name: "AHS Support Page",
                access_token: "page_token_secret_2",
                tasks: ["MANAGE"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/me/adaccounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "act_1001",
                account_id: "1001",
                name: "AHS Main Ad Account",
                currency: "INR",
                timezone_name: "Asia/Kolkata",
                account_status: 1,
                business: { id: "biz_1", name: "AHS Business" },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const initial = await discoverMetaAssets({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_2,
    });

    // Rejects non-Lead-Ads-eligible Page
    await assert.rejects(
      () =>
        saveSelectedMetaAssets(
          TEST_USER_ID,
          { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
          {
            selectedPageIds: ["page_partial_2"],
            selectedAdAccountIds: [],
            expectedRevision: initial.revision,
          }
        ),
      (err: { errorCode?: string; statusCode?: number }) =>
        err.errorCode === "META_ASSET_NOT_READY" && err.statusCode === 400
    );

    // Save eligible Page + Ad Account
    const saved1 = await saveSelectedMetaAssets(
      TEST_USER_ID,
      { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
      {
        selectedPageIds: ["page_eligible_1"],
        selectedAdAccountIds: ["act_1001"],
        expectedRevision: initial.revision,
      }
    );
    assert.equal(saved1.connectedCount, 2);

    const [persistedPage] = await db
      .select()
      .from(adPlatformAccounts)
      .where(
        and(
          eq(adPlatformAccounts.connectionId, conn.id),
          eq(adPlatformAccounts.externalAccountId, "page_eligible_1")
        )
      )
      .limit(1);

    assert.ok(persistedPage);
    assert.equal(persistedPage.status, "connected");
    assert.notEqual(persistedPage.accessToken, "page_token_secret_1");
    assert.equal(decryptSecret(persistedPage.accessToken!), "page_token_secret_1");

    // Stale revision triggers 409 META_ASSETS_CONFLICT
    await assert.rejects(
      () =>
        saveSelectedMetaAssets(
          TEST_USER_ID,
          { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
          {
            selectedPageIds: [],
            selectedAdAccountIds: ["act_1001"],
            expectedRevision: initial.revision,
          }
        ),
      (err: { errorCode?: string; statusCode?: number }) =>
        err.errorCode === "META_ASSETS_CONFLICT" && err.statusCode === 409
    );

    // Deselect Page using current revision -> preserves row ID and sets accessToken = NULL
    const saved2 = await saveSelectedMetaAssets(
      TEST_USER_ID,
      { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
      {
        selectedPageIds: [],
        selectedAdAccountIds: ["act_1001"],
        expectedRevision: saved1.revision,
      }
    );
    assert.equal(saved2.disconnectedCount, 1);

    const [deselectedPage] = await db
      .select()
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, persistedPage.id))
      .limit(1);
    assert.equal(deselectedPage.status, "disconnected");
    assert.equal(deselectedPage.accessToken, null);

    // Re-select Page, then disconnect entire Meta integration -> clears all account tokens
    await saveSelectedMetaAssets(
      TEST_USER_ID,
      { ownershipType: "client", customerId: TEST_CUSTOMER_2 },
      {
        selectedPageIds: ["page_eligible_1"],
        selectedAdAccountIds: ["act_1001"],
        expectedRevision: saved2.revision,
      }
    );

    await disconnectMetaIntegration(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_2,
    });

    const accountsAfterDisconnect = await db
      .select()
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.connectionId, conn.id));

    for (const row of accountsAfterDisconnect) {
      assert.equal(row.status, "disconnected");
      assert.equal(row.accessToken, null);
    }
  });

  it("marks connection expired on Meta Graph API code 190", async () => {
    const conn = await seedScopedConnection(TEST_CUSTOMER_2, [...META_CONFIGURED_SCOPES]);

    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          error: {
            message: "Error validating access token: Session has expired",
            code: 190,
          },
        }),
        { status: 400 }
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        discoverMetaAssets({
          ownershipType: "client",
          customerId: TEST_CUSTOMER_2,
        }),
      (err: { errorCode?: string; statusCode?: number }) =>
        err.errorCode === "META_TOKEN_EXPIRED" && err.statusCode === 401
    );

    const [updatedConn] = await db
      .select()
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, conn.id))
      .limit(1);
    assert.equal(updatedConn.status, "expired");
  });

  it("requests /me/businesses and business{id,name} fields when business_management is granted", async () => {
    await seedScopedConnection(TEST_CUSTOMER_1, [
      ...META_CONFIGURED_SCOPES,
      "business_management",
    ]);
    let businessesCalled = false;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/me/businesses")) {
        businessesCalled = true;
        return new Response(
          JSON.stringify({ data: [{ id: "biz_1", name: "AHS Business" }] }),
          { status: 200 }
        );
      }

      if (url.pathname.endsWith("/me/accounts")) {
        assert.equal(url.searchParams.get("fields")?.includes("business{id,name}"), true);
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "page_eligible_1",
                name: "AHS Official Page",
                access_token: "page_token_secret_1",
                tasks: ["MANAGE", "ADVERTISE"],
                business: { id: "biz_1", name: "AHS Business" },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.pathname.endsWith("/me/adaccounts")) {
        assert.equal(url.searchParams.get("fields")?.includes("business{id,name}"), true);
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "act_1001",
                account_id: "1001",
                name: "AHS Main Ad Account",
                currency: "INR",
                timezone_name: "Asia/Kolkata",
                account_status: 1,
                business: { id: "biz_1", name: "AHS Business" },
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const result = await discoverMetaAssets({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });

    assert.equal(businessesCalled, true);
    assert.equal(result.businessDiscoveryMode, "full");
    assert.deepEqual(result.businesses, [{ id: "biz_1", name: "AHS Business" }]);
  });

  it("runs discovery Graph calls sequentially, handles partial rate-limit failure, and preserves existing connection", async () => {
    const conn = await seedScopedConnection(TEST_CUSTOMER_1, [...META_CONFIGURED_SCOPES]);
    let inFlight = 0;
    let maxInFlight = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const url = new URL(String(input));

        if (url.pathname.endsWith("/me/accounts")) {
          return new Response(
            JSON.stringify({
              error: { code: 17, message: "User request limit reached" },
            }),
            {
              status: 429,
              headers: { "content-type": "application/json", "retry-after": "60" },
            }
          );
        }

        if (url.pathname.endsWith("/me/adaccounts")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "act_1001",
                  account_id: "1001",
                  name: "AHS Main Ad Account",
                  currency: "INR",
                  timezone_name: "Asia/Kolkata",
                  account_status: 1,
                },
              ],
            }),
            { status: 200 }
          );
        }

        return new Response("Not found", { status: 404 });
      } finally {
        inFlight -= 1;
      }
    }) as typeof fetch;

    const result = await discoverMetaAssets({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_1,
    });

    assert.equal(maxInFlight, 1);
    assert.equal(result.discoveryComplete, false);
    assert.equal(result.canSaveSelection, false);
    assert.equal(result.sources.pages.ok, false);
    assert.equal(result.sources.adAccounts.ok, true);
    assert.equal(result.adAccounts.length, 1);

    const [preservedConn] = await db
      .select()
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, conn.id))
      .limit(1);
    assert.equal(preservedConn.status, "connected");
  });
});
