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
  roles,
  users,
} from "@/db/schema";
import {
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/google.constants";
import {
  claimNextPendingGoogleLeadRetrievalJob,
  listGoogleIncomingLeads,
  persistRetrievedGoogleLeadAndFinalizeJob,
  scheduleGoogleLeadRetrievalRetryOrFail,
} from "./google-lead-retrieval.repository";

const TEST_ROLE_ID = 999038;
const TEST_USER_ID = "test-google-ret-repo-user-1";
const TEST_CONN_ID = "test-google-ret-repo-conn-1";
const TEST_ACC_ID = "test-google-ret-repo-acc-1";
const TEST_CAMPAIGN_ID = "test-google-ret-repo-camp-1";
const TEST_FORM_ID = "test-google-ret-repo-form-1";
const TEST_EXT_LEAD_1 = "test-google-ret-repo-lead-1";
const TEST_EXT_LEAD_2 = "test-google-ret-repo-lead-2";

async function cleanupFixtures() {
  const leadIds = [TEST_EXT_LEAD_1, TEST_EXT_LEAD_2];
  const eventIds = leadIds.map((id) => `google:lead:${id}`);
  const jobKeys = leadIds.map((id) => `google:lead_retrieval:${id}`);

  const jobs = await db
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        inArray(adSyncJobs.idempotencyKey, jobKeys)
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
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adCampaigns).where(eq(adCampaigns.id, TEST_CAMPAIGN_ID));
  await db.delete(adPlatformAccounts).where(eq(adPlatformAccounts.id, TEST_ACC_ID));
  await db
    .delete(adPlatformConnections)
    .where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("google-lead-retrieval.repository", () => {
  before(async () => {
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "TestGoogleRetRepoRole",
      code: "test_google_ret_repo_role",
      description: "Test role",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Google Ret Repo User",
      email: "google-ret-repo@example.com",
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
      accessToken: "enc-access",
      refreshToken: "enc-refresh",
      status: "connected",
      connectedById: TEST_USER_ID,
    });

    await db.insert(adPlatformAccounts).values({
      id: TEST_ACC_ID,
      connectionId: TEST_CONN_ID,
      platform: "google",
      assetType: "ad_account",
      externalAccountId: "1112223334",
      name: "Test Google Child Account",
      status: "active",
    });

    await db.insert(adCampaigns).values({
      id: TEST_CAMPAIGN_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalCampaignId: "990011",
      name: "Test Google Campaign",
      status: "ENABLED",
    });

    await db.insert(adLeadForms).values({
      id: TEST_FORM_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalFormId: "880011",
      name: "Test Google Form",
      status: "ENABLED",
    });
  });

  after(async () => {
    await cleanupFixtures();
  });

  it("claims pending jobs, enforces single-running lock, stages lead, and enqueues processing job", async () => {
    const eventId = crypto.randomUUID();
    const jobId = crypto.randomUUID();

    await db.insert(adWebhookEvents).values({
      id: eventId,
      platform: "google",
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: `google:lead:${TEST_EXT_LEAD_1}`,
      externalLeadId: TEST_EXT_LEAD_1,
      payload: JSON.stringify({ lead_id: TEST_EXT_LEAD_1, google_key: "[REDACTED]", form_id: "880011" }),
      status: "queued",
    });

    await db.insert(adSyncJobs).values({
      id: jobId,
      platform: "google",
      webhookEventId: eventId,
      jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `google:lead_retrieval:${TEST_EXT_LEAD_1}`,
      status: "pending",
      metadata: JSON.stringify({
        connectionId: TEST_CONN_ID,
        accountId: TEST_ACC_ID,
        externalLeadId: TEST_EXT_LEAD_1,
        formId: "880011",
        campaignId: "990011",
      }),
    });

    const lockOwner = "worker-test-1";
    const claim1 = await claimNextPendingGoogleLeadRetrievalJob({
      lockOwnerId: lockOwner,
      leaseTtlMs: 60_000,
    });
    assert.equal(claim1.status, "claimed");
    if (claim1.status !== "claimed") return;
    assert.equal(claim1.job.id, jobId);

    const claim2 = await claimNextPendingGoogleLeadRetrievalJob({
      lockOwnerId: "worker-test-2",
      leaseTtlMs: 60_000,
    });
    assert.equal(claim2.status, "locked");

    const finalized = await persistRetrievedGoogleLeadAndFinalizeJob({
      jobId,
      lockOwnerId: lockOwner,
      webhookEventId: eventId,
      currentMetadata: claim1.job.metadata,
      retrievalSource: "google_ads_api",
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      campaignId: TEST_CAMPAIGN_ID,
      formId: TEST_FORM_ID,
      externalLeadId: TEST_EXT_LEAD_1,
      rawPayloadJson: JSON.stringify({ id: TEST_EXT_LEAD_1, secretCheck: "raw" }),
      normalizedPayload: {
        name: "Rohan Mehta",
        phone: "9876543210",
        email: "rohan@example.com",
        company: null,
        requirements: null,
        notes: null,
        platform: "google",
        externalLeadId: TEST_EXT_LEAD_1,
        campaignId: "990011",
        campaignName: "Test Google Campaign",
        adGroupId: null,
        adGroupName: null,
        adId: null,
        adName: null,
        formId: "880011",
        formName: "Test Google Form",
      },
    });

    assert.equal(finalized.finalized, true);

    const [eventRow] = await db
      .select({ status: adWebhookEvents.status })
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.id, eventId));
    assert.equal(eventRow?.status, "processed");

    const [processingJob] = await db
      .select({ id: adSyncJobs.id, status: adSyncJobs.status })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          eq(adSyncJobs.jobType, GOOGLE_LEAD_PROCESSING_JOB_TYPE),
          eq(adSyncJobs.idempotencyKey, `google:lead_processing:${finalized.incomingLeadId}`)
        )
      );
    assert.ok(processingJob);
    assert.equal(processingJob.status, "pending");

    const preview = await listGoogleIncomingLeads({
      page: 1,
      limit: 20,
      search: TEST_EXT_LEAD_1,
    });
    assert.equal(preview.items.length, 1);
    assert.equal(preview.items[0].externalLeadId, TEST_EXT_LEAD_1);
    assert.equal("rawPayload" in preview.items[0], false);
  });

  it("schedules retries and marks permanent failures on ad_webhook_events", async () => {
    const eventId = crypto.randomUUID();
    const jobId = crypto.randomUUID();

    await db.insert(adWebhookEvents).values({
      id: eventId,
      platform: "google",
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: `google:lead:${TEST_EXT_LEAD_2}`,
      externalLeadId: TEST_EXT_LEAD_2,
      payload: JSON.stringify({ lead_id: TEST_EXT_LEAD_2, google_key: "[REDACTED]", form_id: "880011" }),
      status: "queued",
    });

    await db.insert(adSyncJobs).values({
      id: jobId,
      platform: "google",
      webhookEventId: eventId,
      jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `google:lead_retrieval:${TEST_EXT_LEAD_2}`,
      status: "running",
      lockOwnerId: "worker-fail-test",
      leaseExpiresAt: new Date(Date.now() + 60_000),
      retryCount: 0,
      metadata: JSON.stringify({ externalLeadId: TEST_EXT_LEAD_2 }),
    });

    const failRes = await scheduleGoogleLeadRetrievalRetryOrFail({
      jobId,
      lockOwnerId: "worker-fail-test",
      webhookEventId: eventId,
      currentMetadata: JSON.stringify({ externalLeadId: TEST_EXT_LEAD_2 }),
      currentRetryCount: 0,
      retryable: false,
      errorCode: "GOOGLE_ADS_ACCESS_LEVEL_ERROR",
      errorMessage: "Developer token not approved.",
    });

    assert.equal(failRes.outcome, "failed");

    const [eventRow] = await db
      .select({ status: adWebhookEvents.status, errorMessage: adWebhookEvents.errorMessage })
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.id, eventId));
    assert.equal(eventRow?.status, "failed");
    assert.equal(eventRow?.errorMessage, "Developer token not approved.");
  });
});
