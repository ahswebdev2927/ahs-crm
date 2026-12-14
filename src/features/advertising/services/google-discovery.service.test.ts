import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adPlatformConnections,
  auditLogs,
  oauthStates,
  roles,
  users,
} from "@/db/schema";
import { GOOGLE_OAUTH_SCOPES } from "../constants/google.constants";
import {
  completeGoogleOAuthCallback,
  createGoogleAuthSession,
} from "./google-oauth.service";
import {
  discoverGoogleAccounts,
  saveSelectedGoogleAccounts,
  verifyConnectedGoogleAccounts,
} from "./google-discovery.service";
import { findGoogleAccountsByConnection } from "../repositories/google-account.repository";
import { findGoogleConnection } from "../repositories/google-connection.repository";
import { getPlatformConnectionsList } from "./advertising-ui.service";

const TEST_ROLE_ID = 999034;
const TEST_USER_ID = "test-google-disc-user-1";
const TEST_GOOGLE_KEY =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

const ORIGINAL_ENV = { ...process.env };
const ahsScope = { ownershipType: "ahs" as const, customerId: null };

function setValidGoogleEnv(mccId = "123-456-7890") {
  process.env.APP_ENV = "development";
  process.env.GOOGLE_CLIENT_ID = "google-client-id-123.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "GOCSPX-test-google-client-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google/callback";
  process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = mccId;
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "";
  process.env.GOOGLE_ADS_API_VERSION = "v26";
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = TEST_GOOGLE_KEY;
}

function buildMockFetch(options?: {
  accessibleIds?: string[];
  customerClients?: Array<Record<string, unknown>>;
  failProbeIds?: Record<string, { status: number; googleStatus: string; reason: string; message: string }>;
  unauthenticatedFirstSearch?: boolean;
  refreshedAccessToken?: string;
}): typeof fetch {
  let searchCallCount = 0;

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);

    if (url.startsWith("https://oauth2.googleapis.com/tokeninfo")) {
      return new Response(
        JSON.stringify({
          aud: process.env.GOOGLE_CLIENT_ID,
          sub: "sub-disc-1",
          scope: GOOGLE_OAUTH_SCOPES.join(" "),
          expires_in: 3600,
          email: "mcc-admin@ahs.example",
        }),
        { status: 200 }
      );
    }

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const params = new URLSearchParams(bodyStr);
      if (params.get("grant_type") === "refresh_token") {
        return new Response(
          JSON.stringify({
            access_token: options?.refreshedAccessToken ?? "ya29.refreshed",
            expires_in: 3600,
            token_type: "Bearer",
            scope: GOOGLE_OAUTH_SCOPES.join(" "),
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          access_token: "ya29.initial",
          refresh_token: "1//0g_initial_refresh",
          expires_in: 3600,
          token_type: "Bearer",
          scope: GOOGLE_OAUTH_SCOPES.join(" "),
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/customers:listAccessibleCustomers")) {
      const ids = options?.accessibleIds ?? ["1234567890", "1112223334"];
      return new Response(
        JSON.stringify({
          resourceNames: ids.map((id) => `customers/${id}`),
        }),
        { status: 200 }
      );
    }

    const searchMatch = url.match(/\/customers\/(\d{10})\/googleAds:search$/);
    if (searchMatch) {
      const targetId = searchMatch[1];
      searchCallCount += 1;

      if (options?.unauthenticatedFirstSearch && searchCallCount === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 401,
              status: "UNAUTHENTICATED",
              message: "Access token expired",
            },
          }),
          { status: 401 }
        );
      }

      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      if (body.query?.includes("FROM customer_client")) {
        const rows = options?.customerClients ?? [
          {
            customerClient: {
              clientCustomer: "customers/1234567890",
              id: "1234567890",
              descriptiveName: "AHS Test MCC",
              currencyCode: "INR",
              timeZone: "Asia/Kolkata",
              level: 0,
              manager: true,
              status: "ENABLED",
              testAccount: true,
            },
          },
          {
            customerClient: {
              clientCustomer: "customers/1112223334",
              id: "1112223334",
              descriptiveName: "AHS Search Leads",
              currencyCode: "INR",
              timeZone: "Asia/Kolkata",
              level: 1,
              manager: false,
              status: "ENABLED",
              testAccount: true,
            },
          },
          {
            customerClient: {
              clientCustomer: "customers/2223334445",
              id: "2223334445",
              descriptiveName: "Regional Sub-MCC",
              currencyCode: "INR",
              timeZone: "Asia/Kolkata",
              level: 1,
              manager: true,
              status: "ENABLED",
              testAccount: true,
            },
          },
          {
            customerClient: {
              clientCustomer: "customers/3334445556",
              id: "3334445556",
              descriptiveName: "Nested Brand Account",
              currencyCode: "USD",
              timeZone: "America/New_York",
              level: 2,
              manager: false,
              status: "ENABLED",
              testAccount: true,
            },
          },
          {
            customerClient: {
              clientCustomer: "customers/4445556667",
              id: "4445556667",
              descriptiveName: "Suspended Legacy Account",
              currencyCode: "INR",
              timeZone: "Asia/Kolkata",
              level: 1,
              manager: false,
              status: "SUSPENDED",
              testAccount: true,
            },
          },
        ];

        return new Response(JSON.stringify({ results: rows }), { status: 200 });
      }

      if (body.query?.includes("FROM customer LIMIT 1")) {
        const fail = options?.failProbeIds?.[targetId];
        if (fail) {
          return new Response(
            JSON.stringify({
              error: {
                code: fail.status,
                status: fail.googleStatus,
                message: fail.message,
                details: [
                  {
                    errors: [{ errorCode: { authorizationError: fail.reason } }],
                  },
                ],
              },
            }),
            { status: fail.status }
          );
        }

        const nameMap: Record<string, string> = {
          "1112223334": "AHS Search Leads",
          "3334445556": "Nested Brand Account",
        };
        return new Response(
          JSON.stringify({
            results: [
              {
                customer: {
                  id: targetId,
                  descriptiveName: nameMap[targetId] ?? `Account ${targetId}`,
                  currencyCode: targetId === "3334445556" ? "USD" : "INR",
                  timeZone: targetId === "3334445556" ? "America/New_York" : "Asia/Kolkata",
                  status: "ENABLED",
                  manager: false,
                  testAccount: true,
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
    }

    return new Response(JSON.stringify({ error: "unexpected_url", url }), { status: 404 });
  }) as typeof fetch;
}

describe("Phase 3.3 — Google MCC Verification & Child Account Discovery Service", () => {
  before(async () => {
    setValidGoogleEnv();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Google Discovery Role",
        code: "test_google_disc_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: "Google Discovery Admin",
        email: "google-disc-admin@ahs.local",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      })
      .onConflictDoNothing();

    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
  });

  after(async () => {
    process.env = { ...ORIGINAL_ENV };
    await db.delete(auditLogs).where(inArray(auditLogs.userId, [TEST_USER_ID]));
    await db.delete(oauthStates).where(inArray(oauthStates.userId, [TEST_USER_ID]));
    await db
      .delete(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));
    await db.delete(users).where(inArray(users.id, [TEST_USER_ID]));
    await db.delete(roles).where(inArray(roles.id, [TEST_ROLE_ID]));
  });

  it("verifies MCC, partitions sub-MCCs & inactive accounts, probes & saves selected children, and preserves IDs on update", async () => {
    setValidGoogleEnv();
    const baseNow = Date.now();
    const nowFn = () => baseNow;

    const session = await createGoogleAuthSession(TEST_USER_ID, ahsScope, { nowFn });
    const state = new URL(session.authUrl).searchParams.get("state")!;
    const connection = await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "oauth-code", state },
        encryptedStateCookie: session.encryptedStateCookie,
        currentUserId: TEST_USER_ID,
        ownershipScope: ahsScope,
      },
      { nowFn, fetchFn: buildMockFetch() }
    );

    // 1) Discovery verifies MCC, excludes level=0 MCC from child list, marks sub-MCC & SUSPENDED unselectable
    const discovery = await discoverGoogleAccounts(ahsScope, {
      nowFn: () => baseNow + 1000,
      fetchFn: buildMockFetch(),
    });
    assert.equal(discovery.mcc.customerId, "1234567890");
    assert.equal(discovery.mcc.descriptiveName, "AHS Test MCC");
    assert.equal(discovery.mcc.verified, true);
    assert.equal(discovery.accounts.length, 4);
    assert.equal(
      discovery.accounts.some((a) => a.externalAccountId === "1234567890"),
      false
    );
    assert.equal(discovery.summary.selectableCount, 2);
    assert.equal(discovery.summary.subMccCount, 1);
    assert.equal(discovery.summary.inactiveCount, 1);

    const subMcc = discovery.accounts.find((a) => a.externalAccountId === "2223334445");
    assert.equal(subMcc?.selectable, false);
    const suspended = discovery.accounts.find((a) => a.externalAccountId === "4445556667");
    assert.equal(suspended?.selectable, false);

    // 2) Rejects MCC ID in selectedAccountIds, sub-MCC selection, and conflict revision
    await assert.rejects(
      () =>
        saveSelectedGoogleAccounts(
          TEST_USER_ID,
          ahsScope,
          { selectedAccountIds: ["1234567890"], expectedRevision: discovery.revision },
          { nowFn, fetchFn: buildMockFetch() }
        ),
      /Manager Account \(MCC\) ID cannot be saved/i
    );

    await assert.rejects(
      () =>
        saveSelectedGoogleAccounts(
          TEST_USER_ID,
          ahsScope,
          { selectedAccountIds: ["2223334445"], expectedRevision: discovery.revision },
          { nowFn, fetchFn: buildMockFetch() }
        ),
      /Sub-manager/i
    );

    await assert.rejects(
      () =>
        saveSelectedGoogleAccounts(
          TEST_USER_ID,
          ahsScope,
          { selectedAccountIds: ["1112223334"], expectedRevision: discovery.revision - 500 },
          { nowFn, fetchFn: buildMockFetch() }
        ),
      /changed while you were editing/i
    );

    // 3) Rejects save when per-account probe fails (e.g. Cloud Project Test access vs prod child)
    await assert.rejects(
      () =>
        saveSelectedGoogleAccounts(
          TEST_USER_ID,
          ahsScope,
          { selectedAccountIds: ["1112223334"], expectedRevision: discovery.revision },
          {
            nowFn,
            fetchFn: buildMockFetch({
              failProbeIds: {
                "1112223334": {
                  status: 403,
                  googleStatus: "PERMISSION_DENIED",
                  reason: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
                  message: "This project is only approved for use with test accounts.",
                },
              },
            }),
          }
        ),
      /failed accessibility verification/i
    );

    // 4) Valid save persists both direct and nested ENABLED child accounts with MCC relationship
    const save1 = await saveSelectedGoogleAccounts(
      TEST_USER_ID,
      ahsScope,
      {
        selectedAccountIds: ["1112223334", "3334445556"],
        expectedRevision: discovery.revision,
      },
      { nowFn: () => baseNow + 2000, fetchFn: buildMockFetch() }
    );
    assert.equal(save1.connectedCount, 2);
    assert.equal(save1.disconnectedCount, 0);

    const rowsAfterSave1 = await findGoogleAccountsByConnection(connection.id);
    assert.equal(rowsAfterSave1.length, 2);
    const child1Before = rowsAfterSave1.find((r) => r.externalAccountId === "1112223334")!;
    assert.equal(child1Before.externalBusinessId, "1234567890");
    assert.equal(child1Before.businessName, "AHS Test MCC");
    assert.equal(child1Before.status, "connected");

    // 5) Check UI list summary exposes selected child accounts safely
    const uiConnections = await getPlatformConnectionsList();
    const googleUi = uiConnections.find((c) => c.platform === "google");
    assert.equal(googleUi?.connectedGoogleAccounts?.accounts.length, 2);
    assert.equal(googleUi?.google?.mccDescriptiveName, "AHS Test MCC");

    // 6) Deselecting 3334445556 marks it disconnected while preserving 1112223334 row ID
    const save2 = await saveSelectedGoogleAccounts(
      TEST_USER_ID,
      ahsScope,
      {
        selectedAccountIds: ["1112223334"],
        expectedRevision: save1.revision,
      },
      { nowFn: () => baseNow + 3000, fetchFn: buildMockFetch() }
    );
    assert.equal(save2.connectedCount, 1);
    assert.equal(save2.disconnectedCount, 1);

    const rowsAfterSave2 = await findGoogleAccountsByConnection(connection.id);
    const child1After = rowsAfterSave2.find((r) => r.externalAccountId === "1112223334")!;
    const child2After = rowsAfterSave2.find((r) => r.externalAccountId === "3334445556")!;
    assert.equal(child1After.id, child1Before.id);
    assert.equal(child1After.status, "connected");
    assert.equal(child2After.status, "disconnected");

    // 7) Standalone verify re-probes saved account & handles unauthenticated retry
    const verifyRes = await verifyConnectedGoogleAccounts(TEST_USER_ID, ahsScope, {
      nowFn: () => baseNow + 4000,
      fetchFn: buildMockFetch({ unauthenticatedFirstSearch: true }),
    });
    assert.equal(verifyRes.verifiedCount, 1);
    assert.equal(verifyRes.failedCount, 0);

    // 8) Configured MCC mismatch in .env blocks discovery
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = "9998887776";
    await assert.rejects(
      () => discoverGoogleAccounts(ahsScope, { nowFn, fetchFn: buildMockFetch() }),
      /differs from connected MCC/i
    );

    // 9) Non-manager account configured as MCC is rejected
    setValidGoogleEnv("123-456-7890");
    await assert.rejects(
      () =>
        discoverGoogleAccounts(ahsScope, {
          nowFn,
          fetchFn: buildMockFetch({
            customerClients: [
              {
                customerClient: {
                  clientCustomer: "customers/1234567890",
                  id: "1234567890",
                  descriptiveName: "Not An MCC",
                  level: 0,
                  manager: false,
                  status: "ENABLED",
                },
              },
            ],
          }),
        }),
      /not a Manager Account \(MCC\)/i
    );

    const connAfter = await findGoogleConnection(ahsScope);
    assert.ok(connAfter);
  });
});
