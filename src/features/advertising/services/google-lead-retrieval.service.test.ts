import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adCampaigns,
  adIncomingLeads,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
  adWebhookEvents,
  auditLogs,
  roles,
  users,
} from "@/db/schema";
import { GOOGLE_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/google.constants";
import { encryptSecretWithKey } from "../utils/encryption";
import {
  getGoogleIncomingLeadsPreview,
  processPendingGoogleLeadRetrievalJobs,
  retrieveAndStageSingleGoogleLead,
} from "./google-lead-retrieval.service";

const TEST_ROLE_ID = 999039;
const TEST_USER_ID = "test-google-ret-svc-user-1";
const TEST_CONN_ID = "test-google-ret-svc-conn-1";
const TEST_ACC_ID = "test-google-ret-svc-acc-1";
const TEST_CAMPAIGN_ID = "test-google-ret-svc-camp-1";
const TEST_FORM_ID = "test-google-ret-svc-form-1";
const TEST_LEAD_API = "test-google-ret-svc-lead-api";
const TEST_LEAD_FALLBACK = "test-google-ret-svc-lead-fb";
const TEST_LEAD_ERR = "test-google-ret-svc-lead-err";
const TEST_LEAD_SINGLE = "test-google-ret-svc-lead-single";
const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ORIGINAL_ENV = {
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI,
  GOOGLE_ADS_DEVELOPER_TOKEN: process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
  GOOGLE_ADS_MCC_CUSTOMER_ID: process.env.GOOGLE_ADS_MCC_CUSTOMER_ID,
  GOOGLE_TOKEN_ENCRYPTION_KEY: process.env.GOOGLE_TOKEN_ENCRYPTION_KEY,
};

async function cleanupFixtures() {
  const leadIds = [TEST_LEAD_API, TEST_LEAD_FALLBACK, TEST_LEAD_ERR, TEST_LEAD_SINGLE];
  const eventIds = leadIds.map((id) => `google:lead:${id}`);
  const retrievalKeys = leadIds.map((id) => `google:lead_retrieval:${id}`);

  const jobs = await db
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        inArray(adSyncJobs.idempotencyKey, retrievalKeys)
      )
    );
  const jobIds = jobs.map((j) => j.id);
  if (jobIds.length > 0) {
    await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, jobIds));
    await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, jobIds));
  }

  const incomingRows = await db
    .select({ id: adIncomingLeads.id })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        inArray(adIncomingLeads.externalLeadId, leadIds)
      )
    );
  const procKeys = incomingRows.map((r) => `google:lead_processing:${r.id}`);
  if (procKeys.length > 0) {
    await db
      .delete(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          inArray(adSyncJobs.idempotencyKey, procKeys)
        )
      );
  }

  await db
    .delete(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        inArray(adIncomingLeads.externalLeadId, leadIds)
      )
    );
  await db
    .delete(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        inArray(adWebhookEvents.eventId, eventIds)
      )
    );
  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_USER_ID));
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adCampaigns).where(eq(adCampaigns.id, TEST_CAMPAIGN_ID));
  await db.delete(adPlatformAccounts).where(eq(adPlatformAccounts.id, TEST_ACC_ID));
  await db
    .delete(adPlatformConnections)
    .where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("google-lead-retrieval.service", () => {
  before(async () => {
    process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
    process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google/callback";
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-dev-token";
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = "1234567890";
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = TEST_ENC_KEY;

    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "TestGoogleRetSvcRole",
      code: "test_google_ret_svc_role",
      description: "Test role",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Google Ret Svc User",
      email: "google-ret-svc@example.com",
      passwordHash: "hash",
      roleId: TEST_ROLE_ID,
      status: "active",
    });

    await db.insert(adPlatformConnections).values({
      id: TEST_CONN_ID,
      platform: "google",
      ownershipType: "ahs",
      customerId: null,
      name: "Test Google MCC",
      accessToken: encryptSecretWithKey("ya29.valid-token", TEST_ENC_KEY),
      refreshToken: encryptSecretWithKey("1//valid-refresh", TEST_ENC_KEY),
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      metadata: JSON.stringify({ mccCustomerId: "1234567890" }),
      status: "connected",
      connectedById: TEST_USER_ID,
    });

    await db.insert(adPlatformAccounts).values({
      id: TEST_ACC_ID,
      connectionId: TEST_CONN_ID,
      platform: "google",
      assetType: "ad_account",
      externalAccountId: "2223334445",
      name: "Child Account",
      status: "active",
    });

    await db.insert(adCampaigns).values({
      id: TEST_CAMPAIGN_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalCampaignId: "770011",
      name: "Google Search 2026",
      status: "ENABLED",
    });

    await db.insert(adLeadForms).values({
      id: TEST_FORM_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalFormId: "660011",
      name: "Solar Inquiry Form",
      status: "ENABLED",
    });
  });

  after(async () => {
    await cleanupFixtures();
    process.env.GOOGLE_CLIENT_ID = ORIGINAL_ENV.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = ORIGINAL_ENV.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_REDIRECT_URI = ORIGINAL_ENV.GOOGLE_REDIRECT_URI;
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = ORIGINAL_ENV.GOOGLE_ADS_DEVELOPER_TOKEN;
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = ORIGINAL_ENV.GOOGLE_ADS_MCC_CUSTOMER_ID;
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = ORIGINAL_ENV.GOOGLE_TOKEN_ENCRYPTION_KEY;
  });

  it("retrieves via Google Ads API for mapped accounts and falls back to webhook payload only when unmapped", async () => {
    const apiEventId = crypto.randomUUID();
    const fbEventId = crypto.randomUUID();

    await db.insert(adWebhookEvents).values([
      {
        id: apiEventId,
        platform: "google",
        connectionId: TEST_CONN_ID,
        accountId: TEST_ACC_ID,
        eventId: `google:lead:${TEST_LEAD_API}`,
        externalLeadId: TEST_LEAD_API,
        payload: JSON.stringify({
          lead_id: TEST_LEAD_API,
          google_key: "[REDACTED]",
          form_id: "660011",
          campaign_id: "770011",
          user_column_data: [],
        }),
        status: "queued",
      },
      {
        id: fbEventId,
        platform: "google",
        connectionId: null,
        accountId: null,
        eventId: `google:lead:${TEST_LEAD_FALLBACK}`,
        externalLeadId: TEST_LEAD_FALLBACK,
        payload: JSON.stringify({
          lead_id: TEST_LEAD_FALLBACK,
          google_key: "[REDACTED]",
          form_id: "999999",
          user_column_data: [
            { column_id: "FULL_NAME", string_value: "Fallback Lead" },
            { column_id: "PHONE_NUMBER", string_value: "+91 98111 22334" },
          ],
        }),
        status: "queued",
      },
    ]);

    await db.insert(adSyncJobs).values([
      {
        id: crypto.randomUUID(),
        platform: "google",
        webhookEventId: apiEventId,
        jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
        idempotencyKey: `google:lead_retrieval:${TEST_LEAD_API}`,
        status: "pending",
        metadata: JSON.stringify({
          connectionId: TEST_CONN_ID,
          accountId: TEST_ACC_ID,
          externalLeadId: TEST_LEAD_API,
          formId: "660011",
          campaignId: "770011",
          receivedAt: "2026-12-16T05:00:00.000Z",
        }),
      },
      {
        id: crypto.randomUUID(),
        platform: "google",
        webhookEventId: fbEventId,
        jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
        idempotencyKey: `google:lead_retrieval:${TEST_LEAD_FALLBACK}`,
        status: "pending",
        metadata: JSON.stringify({
          connectionId: null,
          accountId: null,
          externalLeadId: TEST_LEAD_FALLBACK,
          formId: "999999",
          receivedAt: "2026-12-16T05:01:00.000Z",
        }),
      },
    ]);

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              leadFormSubmissionData: {
                id: TEST_LEAD_API,
                asset: "customers/2223334445/assets/660011",
                campaign: "customers/2223334445/campaigns/770011",
                submissionDateTime: "2026-12-16 05:00:00",
                leadFormSubmissionFields: [
                  { fieldType: "FULL_NAME", fieldValue: "API Lead" },
                  { fieldType: "EMAIL", fieldValue: "api@example.com" },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )) as typeof fetch;

    const summary = await processPendingGoogleLeadRetrievalJobs(
      { limit: 10, triggeredByUserId: TEST_USER_ID },
      { fetchFn: mockFetch }
    );

    assert.equal(summary.claimed, 2);
    assert.equal(summary.succeeded, 2);
    assert.equal(summary.failed, 0);

    const preview = await getGoogleIncomingLeadsPreview({
      page: 1,
      limit: 20,
      search: "test-google-ret-svc-lead-",
    });
    assert.equal(preview.items.length, 2);
    const apiItem = preview.items.find((i) => i.externalLeadId === TEST_LEAD_API);
    const fbItem = preview.items.find((i) => i.externalLeadId === TEST_LEAD_FALLBACK);
    assert.equal(apiItem?.normalizedLead?.name, "API Lead");
    assert.equal(apiItem?.campaignName, "Google Search 2026");
    assert.equal(fbItem?.normalizedLead?.name, "Fallback Lead");
    assert.equal(fbItem?.normalizedLead?.phone, "9811122334");
  });

  it("fails with identifiable Google error code on access-level error without falling back to webhook", async () => {
    const errEventId = crypto.randomUUID();
    const errJobId = crypto.randomUUID();

    await db.insert(adWebhookEvents).values({
      id: errEventId,
      platform: "google",
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: `google:lead:${TEST_LEAD_ERR}`,
      externalLeadId: TEST_LEAD_ERR,
      payload: JSON.stringify({
        lead_id: TEST_LEAD_ERR,
        google_key: "[REDACTED]",
        form_id: "660011",
        user_column_data: [{ column_id: "FULL_NAME", string_value: "Should Not Fallback" }],
      }),
      status: "queued",
    });

    await db.insert(adSyncJobs).values({
      id: errJobId,
      platform: "google",
      webhookEventId: errEventId,
      jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `google:lead_retrieval:${TEST_LEAD_ERR}`,
      status: "pending",
      metadata: JSON.stringify({
        connectionId: TEST_CONN_ID,
        accountId: TEST_ACC_ID,
        externalLeadId: TEST_LEAD_ERR,
        formId: "660011",
      }),
    });

    const accessErrFetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "The developer token is not approved.",
            details: [
              {
                errors: [
                  {
                    errorCode: {
                      authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED",
                    },
                  },
                ],
              },
            ],
          },
        }),
        { status: 403 }
      )) as typeof fetch;

    const summary = await processPendingGoogleLeadRetrievalJobs(
      { limit: 5 },
      { fetchFn: accessErrFetch }
    );

    assert.equal(summary.claimed, 1);
    assert.equal(summary.failed, 1);

    const [job] = await db
      .select({ status: adSyncJobs.status, metadata: adSyncJobs.metadata })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, errJobId));
    assert.equal(job?.status, "failed");
    assert.ok(job?.metadata?.includes("GOOGLE_CLOUD_PROJECT_ACCESS_DENIED"));
  });

  it("retrieves and stages a single Google lead on demand", async () => {
    const singleFetch = (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              leadFormSubmissionData: {
                id: TEST_LEAD_SINGLE,
                asset: "customers/2223334445/assets/660011",
                campaign: "customers/2223334445/campaigns/770011",
                leadFormSubmissionFields: [
                  { fieldType: "FULL_NAME", fieldValue: "Single Fetch Lead" },
                  { fieldType: "PHONE_NUMBER", fieldValue: "9876500001" },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )) as typeof fetch;

    const res = await retrieveAndStageSingleGoogleLead(
      TEST_USER_ID,
      { leadId: TEST_LEAD_SINGLE, accountId: TEST_ACC_ID },
      { fetchFn: singleFetch }
    );

    assert.equal(res.created, true);
    assert.equal(res.retrievalSource, "google_ads_api");
    assert.equal(res.normalizedLead.name, "Single Fetch Lead");
  });
});
