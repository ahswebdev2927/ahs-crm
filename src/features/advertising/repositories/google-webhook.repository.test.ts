import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adCampaigns,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adWebhookEvents,
  roles,
  users,
} from "@/db/schema";
import { GOOGLE_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/google.constants";
import {
  getGoogleWebhookStatusSummary,
  persistGoogleLeadWebhookAndEnqueueJob,
  persistIgnoredGoogleWebhookEvent,
  resolveGoogleWebhookContext,
} from "./google-webhook.repository";

const TEST_ROLE_ID = 999037;
const TEST_USER_ID = "test-google-webhook-repo-user-1";
const TEST_CONN_ID = "test-google-webhook-repo-conn-1";
const TEST_ACC_ID = "test-google-webhook-repo-acc-1";
const TEST_CAMPAIGN_ID = "test-google-webhook-repo-camp-1";
const TEST_FORM_ID = "test-google-webhook-repo-form-1";
const TEST_EVENT_PREFIX = "google:lead:test-repo-";
const TEST_IGNORED_EVENT_ID = "google:test:test-repo-ignored-1";

async function cleanupFixtures() {
  const testEventIds = [
    `${TEST_EVENT_PREFIX}1`,
    `${TEST_EVENT_PREFIX}2`,
    TEST_IGNORED_EVENT_ID,
  ];
  const testJobKeys = [
    "google:lead_retrieval:test-repo-1",
    "google:lead_retrieval:test-repo-2",
  ];

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE),
        inArray(adSyncJobs.idempotencyKey, testJobKeys)
      )
    );
  await db
    .delete(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        inArray(adWebhookEvents.eventId, testEventIds)
      )
    );
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adCampaigns).where(eq(adCampaigns.id, TEST_CAMPAIGN_ID));
  await db
    .delete(adPlatformAccounts)
    .where(eq(adPlatformAccounts.connectionId, TEST_CONN_ID));
  await db
    .delete(adPlatformConnections)
    .where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Lead Form Webhook Repository", () => {
  before(async () => {
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Google Webhook Repo Role",
      code: "test_google_webhook_repo_role",
      description: "Test role for Google webhook repository",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Google Webhook Repo Admin",
      email: "google-webhook-repo@test.local",
      passwordHash: "hashed",
      roleId: TEST_ROLE_ID,
      status: "active",
    });

    await db.insert(adPlatformConnections).values({
      id: TEST_CONN_ID,
      platform: "google",
      ownershipType: "ahs",
      customerId: null,
      name: "AHS Google Ads MCC",
      status: "connected",
      accessToken: "encrypted-access",
      refreshToken: "encrypted-refresh",
      connectedById: TEST_USER_ID,
    });

    await db.insert(adPlatformAccounts).values({
      id: TEST_ACC_ID,
      connectionId: TEST_CONN_ID,
      platform: "google",
      assetType: "ad_account",
      externalAccountId: "1112223334",
      name: "AHS Child Account",
      currency: "INR",
      timezone: "Asia/Kolkata",
      status: "active",
    });

    await db.insert(adCampaigns).values({
      id: TEST_CAMPAIGN_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalCampaignId: "99001122",
      name: "Search Lead Campaign",
      status: "ENABLED",
    });

    await db.insert(adLeadForms).values({
      id: TEST_FORM_ID,
      accountId: TEST_ACC_ID,
      platform: "google",
      externalFormId: "88001122",
      name: "AHS Enquiry Form",
      status: "ENABLED",
    });
  });

  after(async () => {
    await cleanupFixtures();
  });

  it("resolves form, campaign, account, and connection context when synced, and falls back cleanly when unsynced", async () => {
    const matched = await resolveGoogleWebhookContext({
      formExternalId: "88001122",
      campaignExternalId: "99001122",
    });

    assert.equal(matched.connectionId, TEST_CONN_ID);
    assert.equal(matched.accountId, TEST_ACC_ID);
    assert.equal(matched.internalFormId, TEST_FORM_ID);
    assert.equal(matched.internalCampaignId, TEST_CAMPAIGN_ID);

    const unsynced = await resolveGoogleWebhookContext({
      formExternalId: "non-existent-form-999",
      campaignExternalId: "non-existent-camp-999",
    });

    assert.equal(unsynced.connectionId, TEST_CONN_ID);
    assert.equal(unsynced.accountId, null);
    assert.equal(unsynced.internalFormId, null);
    assert.equal(unsynced.internalCampaignId, null);
  });

  it("atomically persists lead webhook event and enqueues retrieval job idempotently", async () => {
    const first = await persistGoogleLeadWebhookAndEnqueueJob({
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: `${TEST_EVENT_PREFIX}1`,
      idempotencyKey: "google:lead_retrieval:test-repo-1",
      externalLeadId: "test-repo-1",
      payloadJson: JSON.stringify({ lead_id: "test-repo-1", google_key: "[REDACTED]" }),
      jobMetadataJson: JSON.stringify({ externalLeadId: "test-repo-1" }),
    });

    assert.equal(first.outcome, "created");
    assert.ok(first.syncJobId);

    const duplicate = await persistGoogleLeadWebhookAndEnqueueJob({
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: `${TEST_EVENT_PREFIX}1`,
      idempotencyKey: "google:lead_retrieval:test-repo-1",
      externalLeadId: "test-repo-1",
      payloadJson: JSON.stringify({ lead_id: "test-repo-1", google_key: "[REDACTED]" }),
      jobMetadataJson: JSON.stringify({ externalLeadId: "test-repo-1" }),
    });

    assert.equal(duplicate.outcome, "duplicate");
    assert.equal(duplicate.syncJobId, null);
  });

  it("persists ignored test webhook events without creating sync jobs and reports summary counts", async () => {
    const ignored = await persistIgnoredGoogleWebhookEvent({
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: TEST_IGNORED_EVENT_ID,
      externalLeadId: "test-repo-ignored-1",
      payloadJson: JSON.stringify({ is_test: true, google_key: "[REDACTED]" }),
      reason: "Google Ads test webhook event (is_test=true) ignored.",
    });

    assert.equal(ignored.inserted, true);

    const duplicateIgnored = await persistIgnoredGoogleWebhookEvent({
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_ID,
      eventId: TEST_IGNORED_EVENT_ID,
      externalLeadId: "test-repo-ignored-1",
      payloadJson: JSON.stringify({ is_test: true, google_key: "[REDACTED]" }),
      reason: "Google Ads test webhook event (is_test=true) ignored.",
    });

    assert.equal(duplicateIgnored.inserted, false);

    const summary = await getGoogleWebhookStatusSummary(true);
    assert.equal(summary.configured, true);
    assert.ok(summary.eventCounts.queued >= 1);
    assert.ok(summary.eventCounts.ignored >= 1);
    assert.ok(summary.pendingJobsCount >= 1);
    assert.ok(summary.lastEventAt instanceof Date);
  });
});
