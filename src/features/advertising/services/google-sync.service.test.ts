import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  auditLogs,
  oauthStates,
  roles,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { GOOGLE_OAUTH_SCOPES, GOOGLE_SYNC_JOB_TYPE } from "../constants/google.constants";
import {
  completeGoogleOAuthCallback,
  createGoogleAuthSession,
} from "./google-oauth.service";
import { saveSelectedGoogleAccounts } from "./google-discovery.service";
import {
  getGoogleAdvertisingHierarchy,
  getGoogleSyncStatus,
  syncGoogleMetadata,
} from "./google-sync.service";

const TEST_ROLE_ID = 999037;
const TEST_USER_ID = "test-google-sync-svc-user-1";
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

function buildSyncMockFetch(options?: {
  failAccountIds?: Set<string>;
  unauthenticatedFirstSyncCall?: boolean;
  alwaysUnauthenticatedSync?: boolean;
  refreshTokenRevoked?: boolean;
  campaignSet?: "initial" | "updated";
}): typeof fetch {
  let syncQueryCount = 0;

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);

    if (url.startsWith("https://oauth2.googleapis.com/tokeninfo")) {
      return new Response(
        JSON.stringify({
          aud: process.env.GOOGLE_CLIENT_ID,
          sub: "sub-sync-svc-1",
          scope: GOOGLE_OAUTH_SCOPES.join(" "),
          expires_in: 3600,
          email: "mcc-sync@ahs.example",
        }),
        { status: 200 }
      );
    }

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      if (params.get("grant_type") === "refresh_token") {
        if (options?.refreshTokenRevoked) {
          return new Response(
            JSON.stringify({ error: "invalid_grant", error_description: "Token revoked" }),
            { status: 400 }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "ya29.refreshed-sync",
            expires_in: 3600,
            token_type: "Bearer",
            scope: GOOGLE_OAUTH_SCOPES.join(" "),
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          access_token: "ya29.initial-sync",
          refresh_token: "1//0g_sync_refresh",
          expires_in: 3600,
          token_type: "Bearer",
          scope: GOOGLE_OAUTH_SCOPES.join(" "),
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/customers:listAccessibleCustomers")) {
      return new Response(
        JSON.stringify({
          resourceNames: ["customers/1234567890", "customers/1112223334", "customers/2223334445"],
        }),
        { status: 200 }
      );
    }

    const searchMatch = url.match(/\/customers\/(\d{10})\/googleAds:search$/);
    if (!searchMatch) {
      return new Response(JSON.stringify({}), { status: 404 });
    }

    const targetId = searchMatch[1];
    const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
    const q = body.query ?? "";

    // Discovery / Probe endpoints used during setup
    if (q.includes("FROM customer_client")) {
      return new Response(
        JSON.stringify({
          results: [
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
                descriptiveName: "AHS India Search",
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
                descriptiveName: "AHS Global USD",
                currencyCode: "USD",
                timeZone: "America/New_York",
                level: 1,
                manager: false,
                status: "ENABLED",
                testAccount: true,
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (q.includes("FROM customer LIMIT 1")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              customer: {
                id: targetId,
                descriptiveName: targetId === "1112223334" ? "AHS India Search" : "AHS Global USD",
                currencyCode: targetId === "1112223334" ? "INR" : "USD",
                timeZone: targetId === "1112223334" ? "Asia/Kolkata" : "America/New_York",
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

    // Metadata Sync GAQL queries
    syncQueryCount += 1;
    if (
      options?.alwaysUnauthenticatedSync ||
      (options?.unauthenticatedFirstSyncCall && syncQueryCount === 1)
    ) {
      return new Response(
        JSON.stringify({
          error: { code: 401, status: "UNAUTHENTICATED", message: "Expired access token" },
        }),
        { status: 401 }
      );
    }

    if (options?.failAccountIds?.has(targetId)) {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "User permission denied on child account",
            details: [
              {
                errors: [{ errorCode: { authorizationError: "USER_PERMISSION_DENIED" } }],
              },
            ],
          },
        }),
        { status: 403 }
      );
    }

    if (q.includes("FROM campaign ")) {
      if (targetId === "2223334445") {
        return new Response(
          JSON.stringify({
            results: [
              {
                campaign: {
                  id: "9001",
                  resourceName: "customers/2223334445/campaigns/9001",
                  name: "Global Search",
                  status: "ENABLED",
                  advertisingChannelType: "SEARCH",
                },
                campaignBudget: {
                  id: "9101",
                  amountMicros: "200000000",
                  period: "DAILY",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      const campResults =
        options?.campaignSet === "updated"
          ? [
              {
                campaign: {
                  id: "1001",
                  resourceName: "customers/1112223334/campaigns/1001",
                  name: "Solar Search Updated",
                  status: "PAUSED",
                  primaryStatus: "PAUSED",
                  advertisingChannelType: "SEARCH",
                },
                campaignBudget: {
                  id: "2001",
                  amountMicros: "750000000",
                  period: "DAILY",
                },
              },
            ]
          : [
              {
                campaign: {
                  id: "1001",
                  resourceName: "customers/1112223334/campaigns/1001",
                  name: "Solar Search",
                  status: "ENABLED",
                  primaryStatus: "ELIGIBLE",
                  advertisingChannelType: "SEARCH",
                },
                campaignBudget: {
                  id: "2001",
                  amountMicros: "500000000",
                  period: "DAILY",
                },
              },
              {
                campaign: {
                  id: "1002",
                  resourceName: "customers/1112223334/campaigns/1002",
                  name: "HVAC Search",
                  status: "ENABLED",
                  advertisingChannelType: "SEARCH",
                },
              },
            ];

      return new Response(JSON.stringify({ results: campResults }), { status: 200 });
    }

    if (q.includes("FROM ad_group ")) {
      if (targetId === "2223334445") {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              adGroup: {
                id: "3001",
                resourceName: "customers/1112223334/adGroups/3001",
                name: "Commercial Solar Group",
                status: "ENABLED",
                type: "SEARCH_STANDARD",
              },
              campaign: { id: "1001" },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (q.includes("FROM ad_group_ad ")) {
      if (targetId === "2223334445") {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              adGroupAd: {
                resourceName: "customers/1112223334/adGroupAds/3001~4001",
                status: "ENABLED",
                ad: {
                  id: "4001",
                  type: "RESPONSIVE_SEARCH_AD",
                  responsiveSearchAd: {
                    headlines: [{ text: "Solar EPC Experts" }],
                  },
                },
              },
              adGroup: { id: "3001" },
              campaign: { id: "1001" },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (q.includes("FROM asset ")) {
      if (targetId === "2223334445") {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              asset: {
                id: "5001",
                resourceName: "customers/1112223334/assets/5001",
                name: "Solar Lead Form",
                leadFormAsset: {
                  businessName: "AHS Solar",
                  headline: "Book Site Survey",
                  callToActionType: "GET_QUOTE",
                  fields: [{ inputType: "FULL_NAME" }, { inputType: "PHONE_NUMBER" }],
                },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (q.includes("FROM campaign_asset ")) {
      if (targetId === "2223334445") {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              campaignAsset: {
                resourceName: "customers/1112223334/campaignAssets/1001~5001~LEAD_FORM",
                campaign: "customers/1112223334/campaigns/1001",
                asset: "customers/1112223334/assets/5001",
                status: "ENABLED",
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;
}

async function cleanupFixtures() {
  await db
    .delete(adSyncJobs)
    .where(and(eq(adSyncJobs.platform, "google"), eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE)));
  await db.delete(adPlatformConnections).where(eq(adPlatformConnections.platform, "google"));
  await db.delete(oauthStates).where(eq(oauthStates.userId, TEST_USER_ID));
  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_USER_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Ads Metadata Sync Service", () => {
  before(async () => {
    setValidGoogleEnv();
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Google Sync Svc Role",
      code: "test_google_sync_svc_role",
      description: "Test role for Google sync service",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Google Sync Service Admin",
      email: "google-sync-svc@test.local",
      passwordHash: "hashed",
      roleId: TEST_ROLE_ID,
      status: "active",
    });
  });

  after(async () => {
    await cleanupFixtures();
    process.env = { ...ORIGINAL_ENV };
  });

  async function seedConnectedGoogleWithAccounts(fetchFn: typeof fetch) {
    await db.delete(adPlatformConnections).where(eq(adPlatformConnections.platform, "google"));
    const session = await createGoogleAuthSession(TEST_USER_ID, ahsScope);
    const state = new URL(session.authUrl).searchParams.get("state")!;
    await completeGoogleOAuthCallback(
      {
        rawQuery: { code: "code-sync-1", state },
        encryptedStateCookie: session.encryptedStateCookie,
        currentUserId: TEST_USER_ID,
        ownershipScope: ahsScope,
      },
      { fetchFn }
    );

    const [conn] = await db
      .select({ updatedAt: adPlatformConnections.updatedAt })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"));

    await saveSelectedGoogleAccounts(
      TEST_USER_ID,
      ahsScope,
      {
        selectedAccountIds: ["1112223334", "2223334445"],
        expectedRevision: conn.updatedAt.getTime(),
      },
      { fetchFn }
    );
  }

  it("syncs connected accounts, retries 401 once, handles partial failures, and archives missing rows", async () => {
    const setupFetch = buildSyncMockFetch();
    await seedConnectedGoogleWithAccounts(setupFetch);

    // 1. Sync with 401 retry on first search request
    const retrySyncFetch = buildSyncMockFetch({ unauthenticatedFirstSyncCall: true });
    const firstResult = await syncGoogleMetadata(TEST_USER_ID, ahsScope, {
      fetchFn: retrySyncFetch,
    });

    assert.equal(firstResult.status, "completed");
    assert.equal(firstResult.partialFailure, false);
    assert.equal(firstResult.summary.accountsProcessed, 2);
    assert.equal(firstResult.summary.campaignsUpserted, 3);
    assert.equal(firstResult.summary.adGroupsUpserted, 1);
    assert.equal(firstResult.summary.adsUpserted, 1);
    assert.equal(firstResult.summary.leadFormsUpserted, 1);

    const hierarchy = await getGoogleAdvertisingHierarchy(ahsScope);
    assert.equal(hierarchy.mccCustomerId, "1234567890");
    assert.equal(hierarchy.accounts.length, 2);

    const inrAcc = hierarchy.accounts.find((a) => a.externalAccountId === "1112223334");
    const usdAcc = hierarchy.accounts.find((a) => a.externalAccountId === "2223334445");
    assert.ok(inrAcc && usdAcc);
    const solarCamp = inrAcc.campaigns.find((c) => c.externalCampaignId === "1001");
    assert.ok(solarCamp);
    assert.equal(solarCamp.dailyBudgetPaise, 50_000);
    assert.equal(solarCamp.linkedLeadForms[0].externalFormId, "5001");
    assert.equal(solarCamp.adGroups[0].ads[0].name, "Solar EPC Experts");
    assert.equal(usdAcc.campaigns[0].dailyBudgetPaise, null);

    // 2. Re-sync with updated campaign and missing campaign 1002 -> archives 1002
    const updateSyncFetch = buildSyncMockFetch({ campaignSet: "updated" });
    const secondResult = await syncGoogleMetadata(TEST_USER_ID, ahsScope, {
      fetchFn: updateSyncFetch,
    });
    assert.equal(secondResult.summary.archivedEntities, 1);

    const statusDto = await getGoogleSyncStatus(ahsScope);
    assert.equal(statusDto.connectionStatus, "connected");
    assert.equal(statusDto.latestJob?.status, "completed");

    // 3. Partial failure: one account fails PERMISSION_DENIED while the other succeeds
    const partialFetch = buildSyncMockFetch({ failAccountIds: new Set(["2223334445"]) });
    const partialResult = await syncGoogleMetadata(TEST_USER_ID, ahsScope, {
      fetchFn: partialFetch,
    });
    assert.equal(partialResult.partialFailure, true);
    assert.equal(partialResult.summary.accountsProcessed, 1);
    assert.equal(partialResult.summary.accountsFailed, 1);
    assert.equal(partialResult.warnings.length, 1);

    const [failedAccRow] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.externalAccountId, "2223334445"));
    assert.ok(JSON.parse(failedAccRow.metadata!).accessibilityError);

    // 4. All accounts failing throws GOOGLE_SYNC_FAILED and marks job failed
    const allFailFetch = buildSyncMockFetch({
      failAccountIds: new Set(["1112223334", "2223334445"]),
    });
    await assert.rejects(
      () => syncGoogleMetadata(TEST_USER_ID, ahsScope, { fetchFn: allFailFetch }),
      (err: unknown) => err instanceof AppError && err.errorCode === "GOOGLE_SYNC_FAILED"
    );

    const failedStatus = await getGoogleSyncStatus(ahsScope);
    assert.equal(failedStatus.latestJob?.status, "failed");
  });

  it("marks connection expired and aborts sync when OAuth consent is revoked", async () => {
    const setupFetch = buildSyncMockFetch();
    await seedConnectedGoogleWithAccounts(setupFetch);

    const revokedFetch = buildSyncMockFetch({ alwaysUnauthenticatedSync: true });
    await assert.rejects(
      () => syncGoogleMetadata(TEST_USER_ID, ahsScope, { fetchFn: revokedFetch }),
      (err: unknown) => err instanceof AppError && err.errorCode === "GOOGLE_CONSENT_REVOKED"
    );

    const statusAfter = await getGoogleSyncStatus(ahsScope);
    assert.equal(statusAfter.connectionStatus, "expired");
    assert.equal(statusAfter.latestJob?.status, "failed");
  });
});
