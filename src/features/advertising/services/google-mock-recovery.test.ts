import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adIncomingLeads,
  adPlatformAccounts,
  adSyncJobs,
  leadStages,
  leads,
  roles,
  users,
} from "@/db/schema";
import { GOOGLE_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/google.constants";
import { searchGoogleAdsGaqlPaginated } from "../providers/google/google-ads.client";
import { googleCampaignSearchRowSchema } from "../schemas/google-sync.schema";
import { processPendingGoogleLeadRetrievalJobs } from "./google-lead-retrieval.service";
import { getGoogleConnectionHealth } from "./google-oauth.service";
import {
  retryGoogleSyncJobs,
  runGoogleReconciliation,
} from "./google-recovery.service";
import { handleMockGoogleAdsRequest } from "./__mocks__/google-ads-api.mock";
import {
  getGoogleMockServerCredentials,
  resetGoogleMockRuntimeState,
  setGoogleMockScenario,
} from "./__mocks__/google-mock-config";
import {
  resetMockGoogleEnvironment,
  seedMockGoogleEnvironment,
} from "./__mocks__/google-mock-control.service";
import { dispatchMockGoogleWebhookToHandler } from "./__mocks__/google-webhook.simulator";

const TEST_ROLE_ID = 999021;
const TEST_ADMIN_ID = "test-google-mock-rec-admin";

let originalMockEnv: string | undefined;
let originalGoogleMockEnv: string | undefined;
let originalClientId: string | undefined;
let originalClientSecret: string | undefined;
let originalRedirectUri: string | undefined;
let originalMccId: string | undefined;
let originalWebhookSecret: string | undefined;
let originalEncKey: string | undefined;

async function cleanupRecovery() {
  await resetMockGoogleEnvironment();

  const extraLeads = await db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.createdById, TEST_ADMIN_ID));
  if (extraLeads.length > 0) {
    await db.delete(leads).where(inArray(leads.id, extraLeads.map((l) => l.id)));
  }

  await db.delete(users).where(eq(users.id, TEST_ADMIN_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Ads Mock Failure, Recovery & Resilience", { concurrency: 1 }, () => {
  before(async () => {
    originalMockEnv = process.env.ADS_MOCK_MODE;
    originalGoogleMockEnv = process.env.GOOGLE_ADS_MOCK_MODE;
    originalClientId = process.env.GOOGLE_CLIENT_ID;
    originalClientSecret = process.env.GOOGLE_CLIENT_SECRET;
    originalRedirectUri = process.env.GOOGLE_REDIRECT_URI;
    originalMccId = process.env.GOOGLE_ADS_MCC_CUSTOMER_ID;
    originalWebhookSecret = process.env.GOOGLE_WEBHOOK_SECRET;
    originalEncKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;

    process.env.ADS_MOCK_MODE = "true";
    delete process.env.GOOGLE_ADS_MOCK_MODE;
    const creds = getGoogleMockServerCredentials();
    process.env.GOOGLE_CLIENT_ID = creds.clientId;
    process.env.GOOGLE_CLIENT_SECRET = creds.clientSecret;
    process.env.GOOGLE_REDIRECT_URI = creds.redirectUri;
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = creds.mccCustomerId;
    process.env.GOOGLE_WEBHOOK_SECRET = creds.webhookSecret;
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY =
      process.env.GOOGLE_TOKEN_ENCRYPTION_KEY &&
      process.env.GOOGLE_TOKEN_ENCRYPTION_KEY.length >= 32
        ? process.env.GOOGLE_TOKEN_ENCRYPTION_KEY
        : "mock_google_token_encryption_key_32chars_min";

    resetGoogleMockRuntimeState();

    const [stage] = await db.select({ id: leadStages.id }).from(leadStages).limit(1);
    assert.ok(stage, "At least one lead stage must exist in database");

    await cleanupRecovery();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Google Recovery Role",
      code: "test_google_rec_role",
    });

    await db.insert(users).values({
      id: TEST_ADMIN_ID,
      name: "Google Recovery Admin",
      email: "google.rec.admin@ahs-test.invalid",
      passwordHash: "hash",
      roleId: TEST_ROLE_ID,
      status: "active",
    });
  });

  after(async () => {
    await new Promise((r) => setTimeout(r, 400));
    await cleanupRecovery();
    process.env.ADS_MOCK_MODE = originalMockEnv;
    process.env.GOOGLE_ADS_MOCK_MODE = originalGoogleMockEnv;
    process.env.GOOGLE_CLIENT_ID = originalClientId;
    process.env.GOOGLE_CLIENT_SECRET = originalClientSecret;
    process.env.GOOGLE_REDIRECT_URI = originalRedirectUri;
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = originalMccId;
    process.env.GOOGLE_WEBHOOK_SECRET = originalWebhookSecret;
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = originalEncKey;
    resetGoogleMockRuntimeState();
  });

  it("recovers after transient 503 failures via retryGoogleSyncJobs and handles rate_limited cooldown", async () => {
    setGoogleMockScenario("healthy");
    await seedMockGoogleEnvironment(TEST_ADMIN_ID);

    // 1. Transient 503 failure -> fails initially, then succeeds on retry
    setGoogleMockScenario("transient_server_error", { transientFailures: 3 });
    await dispatchMockGoogleWebhookToHandler({ leadId: "glead_mock_01_complete" });
    const firstRun = await processPendingGoogleLeadRetrievalJobs({ limit: 5 });
    assert.ok(firstRun.retried + firstRun.failed >= 1);

    setGoogleMockScenario("healthy");
    const retryRes = await retryGoogleSyncJobs(TEST_ADMIN_ID, {
      mode: "bulk",
      jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
      limit: 10,
      runImmediately: true,
    });
    assert.equal(retryRes.dispatched, true);

    const [retrieved] = await db
      .select({ status: adIncomingLeads.status })
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.externalLeadId, "glead_mock_01_complete"));
    assert.equal(retrieved?.status, "pending");

    // 2. Rate limit (429 RESOURCE_EXHAUSTED) -> sets rateLimitResetAt / healthState
    setGoogleMockScenario("rate_limited");
    await dispatchMockGoogleWebhookToHandler({ leadId: "glead_mock_05_campaign_b" });
    const rateLimitedRun = await processPendingGoogleLeadRetrievalJobs({ limit: 5 });
    assert.ok(rateLimitedRun.retried >= 1 || rateLimitedRun.lockedOut);

    const health = await getGoogleConnectionHealth({
      ownershipType: "ahs",
      customerId: null,
    });
    assert.equal(health.healthState, "rate_limited");
    assert.ok(health.rateLimitResetAt !== null);
  });

  it("classifies token_expired (401), permission_denied (403), and access_level_test_only (403)", async () => {
    setGoogleMockScenario("healthy");
    await seedMockGoogleEnvironment(TEST_ADMIN_ID);
    const scope = { ownershipType: "ahs" as const, customerId: null };

    // 1. token_expired -> requiresReauthorization
    setGoogleMockScenario("token_expired");
    await dispatchMockGoogleWebhookToHandler({ leadId: "glead_mock_01_complete" });
    await processPendingGoogleLeadRetrievalJobs({ limit: 5 });

    const expiredHealth = await getGoogleConnectionHealth(scope);
    assert.equal(expiredHealth.requiresReauthorization, true);
    assert.equal(expiredHealth.errorCategory, "consent_revoked");

    // 2. Reseed healthy, then test permission_denied
    setGoogleMockScenario("healthy");
    await seedMockGoogleEnvironment(TEST_ADMIN_ID);
    setGoogleMockScenario("permission_denied");
    await dispatchMockGoogleWebhookToHandler({ leadId: "glead_mock_01_complete" });
    await processPendingGoogleLeadRetrievalJobs({ limit: 5 });

    const [permFailedJob] = await db
      .select({ errorMessage: adSyncJobs.errorMessage, status: adSyncJobs.status })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE)
        )
      );
    assert.ok(permFailedJob);
    assert.equal(permFailedJob.status, "failed");

    // 3. Reseed healthy, then test access_level_test_only
    setGoogleMockScenario("healthy");
    await seedMockGoogleEnvironment(TEST_ADMIN_ID);
    setGoogleMockScenario("access_level_test_only");
    await dispatchMockGoogleWebhookToHandler({ leadId: "glead_mock_01_complete" });
    await processPendingGoogleLeadRetrievalJobs({ limit: 5 });

    const [failedJob] = await db
      .select({ errorMessage: adSyncJobs.errorMessage, status: adSyncJobs.status })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE)
        )
      );
    assert.ok(failedJob);
    assert.equal(failedJob.status, "failed");
  });

  it("enforces v26 pageSize omission, handles invalid_page_token, and backfills missed leads via runGoogleReconciliation", async () => {
    setGoogleMockScenario("healthy");
    const seeded = await seedMockGoogleEnvironment(TEST_ADMIN_ID);

    // 1. Verify searchGoogleAdsGaqlPaginated omits pageSize
    const searchRes = await searchGoogleAdsGaqlPaginated(
      {
        accessToken: "mock_token",
        customerId: "2003004001",
        loginCustomerId: "1002003000",
        query:
          "SELECT campaign.id, campaign.resource_name, campaign.name, campaign.status FROM campaign WHERE campaign.status != 'REMOVED'",
        operation: "test_page_size_omission",
      },
      googleCampaignSearchRowSchema
    );
    assert.equal(searchRes.items.length, 2);

    // 2. Verify mock transport rejects explicit pageSize with PAGE_SIZE_NOT_SUPPORTED
    const rejectedRes = await handleMockGoogleAdsRequest(
      "https://googleads.googleapis.com/v26/customers/2003004001/googleAds:search",
      {
        method: "POST",
        body: JSON.stringify({
          query: "SELECT campaign.id FROM campaign",
          pageSize: 100,
        }),
      }
    );
    assert.equal(rejectedRes.status, 400);
    const rejectedJson = (await rejectedRes.json()) as {
      error?: { status?: string; details?: Array<{ errors?: Array<{ errorCode?: { authorizationError?: string } }> }> };
    };
    assert.equal(rejectedJson.error?.status, "INVALID_ARGUMENT");

    // 3. Verify invalid_page_token scenario returns 400 INVALID_ARGUMENT
    setGoogleMockScenario("invalid_page_token");
    const invalidTokenRes = await handleMockGoogleAdsRequest(
      "https://googleads.googleapis.com/v26/customers/2003004001/googleAds:search",
      {
        method: "POST",
        body: JSON.stringify({
          query: "SELECT campaign.id FROM campaign",
          pageToken: "invalid_mock_page_token",
        }),
      }
    );
    assert.equal(invalidTokenRes.status, 400);

    // 4. Reconciliation backfills missed lead_form_submission_data rows without webhooks
    const [account1] = await db
      .select({ id: adPlatformAccounts.id })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.externalAccountId, "2003004001"));
    assert.ok(account1);

    setGoogleMockScenario("partial_results");
    const reconSummary = await runGoogleReconciliation({
      connectionId: seeded.connectionId,
      accountId: account1.id,
      source: "manual",
      triggeredByUserId: TEST_ADMIN_ID,
      lookbackHours: 48,
    });
    assert.ok(reconSummary.accountBackfill.accountsChecked >= 1);
    assert.ok(reconSummary.accountBackfill.leadsFetched >= 1);
    assert.ok(reconSummary.accountBackfill.leadsNewlyStaged >= 1);
    await new Promise((r) => setTimeout(r, 400));
  });
});
