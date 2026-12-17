import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  adCampaigns,
  adIncomingLeads,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
  auditLogs,
  customers,
  leadStages,
  leads,
  notifications,
  roles,
  users,
} from "@/db/schema";
import {
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_RECONCILIATION_JOB_TYPE,
} from "../constants/google.constants";
import { GoogleAdsApiError } from "../providers/google/google-ads.client";
import { encryptSecretWithKey } from "../utils/encryption";
import { getGoogleConnectionHealth } from "./google-oauth.service";
import {
  retryGoogleSyncJobs,
  runGoogleReconciliation,
} from "./google-recovery.service";

const TEST_ROLE_ID = 999018;
const TEST_USER_ID = "test-google-rec-admin-1";
const TEST_CLIENT_ID = "test-google-rec-client-1";
const TEST_CONN_ID = "test-google-rec-conn-1";
const TEST_ACC_1_ID = "test-google-rec-acc-1";
const TEST_ACC_2_ID = "test-google-rec-acc-2";
const TEST_CAMP_ID = "test-google-rec-camp-1";
const TEST_FORM_ID = "test-google-rec-form-1";
const TEST_EXT_LEAD_BACKFILL = "glead_rec_backfill_01";
const TEST_EXT_LEAD_UNLINKED = "glead_rec_unlinked_01";
const TEST_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function cleanupFixtures() {
  const incomingRows = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        inArray(adIncomingLeads.externalLeadId, [
          TEST_EXT_LEAD_BACKFILL,
          TEST_EXT_LEAD_UNLINKED,
        ])
      )
    );

  const incomingIds = incomingRows.map((r) => r.id);
  const crmLeadIds = incomingRows
    .map((r) => r.crmLeadId)
    .filter((id): id is string => Boolean(id));

  const extraLeads = await db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.createdById, TEST_USER_ID));
  for (const l of extraLeads) {
    if (!crmLeadIds.includes(l.id)) crmLeadIds.push(l.id);
  }

  if (crmLeadIds.length > 0) {
    await db.delete(activities).where(inArray(activities.leadId, crmLeadIds));
    await db
      .delete(notifications)
      .where(inArray(notifications.referenceId, crmLeadIds));
    await db.delete(leads).where(inArray(leads.id, crmLeadIds));
  }
  await db.delete(activities).where(eq(activities.userId, TEST_USER_ID));
  await db.delete(notifications).where(eq(notifications.recipientId, TEST_USER_ID));
  if (incomingIds.length > 0) {
    await db
      .delete(adIncomingLeads)
      .where(inArray(adIncomingLeads.id, incomingIds));
  }

  const googleJobs = await db
    .select({ id: adSyncJobs.id, metadata: adSyncJobs.metadata })
    .from(adSyncJobs)
    .where(eq(adSyncJobs.platform, "google"));

  const testJobIds = googleJobs
    .filter(
      (j) =>
        j.id.startsWith("test-google-rec-") ||
        (j.metadata && j.metadata.includes(TEST_CONN_ID)) ||
        (j.metadata && j.metadata.includes("google-reconcile:"))
    )
    .map((j) => j.id);

  if (testJobIds.length > 0) {
    await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, testJobIds));
    await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, testJobIds));
  }

  // Also clean up any google_reconciliation jobs created during tests
  const reconcileJobs = await db
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE)
      )
    );
  const recIds = reconcileJobs.map((r) => r.id);
  if (recIds.length > 0) {
    await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, recIds));
    await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, recIds));
  }

  await db
    .delete(auditLogs)
    .where(eq(auditLogs.userId, TEST_USER_ID));
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adCampaigns).where(eq(adCampaigns.id, TEST_CAMP_ID));
  await db
    .delete(adPlatformAccounts)
    .where(inArray(adPlatformAccounts.id, [TEST_ACC_1_ID, TEST_ACC_2_ID]));
  await db
    .delete(adPlatformConnections)
    .where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CLIENT_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Recovery & Reconciliation Service", () => {
  let prevEncKey: string | undefined;
  let prevClientId: string | undefined;
  let prevClientSecret: string | undefined;
  let prevRedirectUri: string | undefined;
  let prevMccId: string | undefined;

  before(async () => {
    prevEncKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    prevClientId = process.env.GOOGLE_CLIENT_ID;
    prevClientSecret = process.env.GOOGLE_CLIENT_SECRET;
    prevRedirectUri = process.env.GOOGLE_REDIRECT_URI;
    prevMccId = process.env.GOOGLE_ADS_MCC_CUSTOMER_ID;

    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
    process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google/callback";
    process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = "1234567890";

    await cleanupFixtures();

    const now = new Date();
    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test Google Rec Role",
        code: "test_google_rec_role",
      })
      .onConflictDoNothing();

    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: "Google Recovery Admin",
        email: "google-rec-admin@test.invalid",
        passwordHash: "not-used",
        roleId: TEST_ROLE_ID,
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const existingStages = await db
      .select({ id: leadStages.id })
      .from(leadStages)
      .limit(1);
    if (existingStages.length === 0) {
      await db.insert(leadStages).values({
        name: "New",
        code: "new",
        order: 1,
        createdAt: now,
      });
    }

    const encryptedAccess = encryptSecretWithKey(
      "test-access-token",
      TEST_ENCRYPTION_KEY
    );
    const encryptedRefresh = encryptSecretWithKey(
      "test-refresh-token",
      TEST_ENCRYPTION_KEY
    );

    await db
      .insert(customers)
      .values({
        id: TEST_CLIENT_ID,
        name: "Test Google Rec Client",
        phone: "9998887771",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    await db.insert(adPlatformConnections).values({
      id: TEST_CONN_ID,
      platform: "google",
      ownershipType: "client",
      customerId: TEST_CLIENT_ID,
      name: "Test Google MCC",
      status: "connected",
      accessToken: encryptedAccess,
      refreshToken: encryptedRefresh,
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      connectedById: TEST_USER_ID,
      metadata: JSON.stringify({
        mccCustomerId: "1234567890",
        mccDescriptiveName: "Test MCC",
        hasRefreshToken: true,
        grantedScopes: ["https://www.googleapis.com/auth/adwords"],
      }),
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adPlatformAccounts).values([
      {
        id: TEST_ACC_1_ID,
        connectionId: TEST_CONN_ID,
        platform: "google",
        assetType: "ad_account",
        externalAccountId: "1112223334",
        name: "Child Account 1",
        status: "connected",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: TEST_ACC_2_ID,
        connectionId: TEST_CONN_ID,
        platform: "google",
        assetType: "ad_account",
        externalAccountId: "5556667778",
        name: "Child Account 2",
        status: "connected",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await db.insert(adCampaigns).values({
      id: TEST_CAMP_ID,
      accountId: TEST_ACC_1_ID,
      platform: "google",
      externalCampaignId: "99001122",
      name: "Rec Test Campaign",
      status: "ENABLED",
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adLeadForms).values({
      id: TEST_FORM_ID,
      accountId: TEST_ACC_1_ID,
      platform: "google",
      externalFormId: "88001122",
      name: "Rec Test Form",
      status: "ENABLED",
      createdAt: now,
      updatedAt: now,
    });

    // Unlinked incoming lead to test local metadata link backfill
    await db.insert(adIncomingLeads).values({
      id: crypto.randomUUID(),
      platform: "google",
      connectionId: TEST_CONN_ID,
      accountId: TEST_ACC_1_ID,
      campaignId: null,
      formId: null,
      externalLeadId: TEST_EXT_LEAD_UNLINKED,
      rawPayload: JSON.stringify({ id: TEST_EXT_LEAD_UNLINKED }),
      normalizedPayload: JSON.stringify({
        source: "GOOGLE",
        externalLeadId: TEST_EXT_LEAD_UNLINKED,
        externalCampaignId: "99001122",
        externalFormId: "88001122",
        name: "Unlinked Lead",
        phone: "9876500099",
      }),
      status: "processed",
      createdAt: now,
    });
  });

  after(async () => {
    await cleanupFixtures();
    if (prevEncKey === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = prevEncKey;
    if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevClientSecret;
    if (prevRedirectUri === undefined) delete process.env.GOOGLE_REDIRECT_URI;
    else process.env.GOOGLE_REDIRECT_URI = prevRedirectUri;
    if (prevMccId === undefined) delete process.env.GOOGLE_ADS_MCC_CUSTOMER_ID;
    else process.env.GOOGLE_ADS_MCC_CUSTOMER_ID = prevMccId;
  });

  it("reconciles missed GAQL submissions, isolates child-account permission errors, and backfills local hierarchy links", async () => {
    const summary = await runGoogleReconciliation({
      source: "manual",
      connectionId: TEST_CONN_ID,
      triggeredByUserId: TEST_USER_ID,
      fetchSubmissionsFn: async (input) => {
        if (input.childCustomerId === "5556667778") {
          throw new GoogleAdsApiError(
            "The authorized Google account does not have permission to access this Google Ads resource.",
            403,
            "GOOGLE_ADS_PERMISSION_DENIED",
            {
              googleStatus: "PERMISSION_DENIED",
              googleErrorReason: "USER_PERMISSION_DENIED",
              isPermissionDenied: true,
            }
          );
        }

        return {
          items: [
            {
              id: TEST_EXT_LEAD_BACKFILL,
              resourceName: `customers/1112223334/leadFormSubmissionData/${TEST_EXT_LEAD_BACKFILL}`,
              formId: "88001122",
              campaignId: "99001122",
              adGroupId: null,
              adId: null,
              gclid: "gclid-rec-01",
              submissionDateTime: "2026-12-17 08:00:00",
              fields: [
                { fieldType: "FULL_NAME", fieldValue: "Rohan Mehta" },
                { fieldType: "PHONE_NUMBER", fieldValue: "+919876543210" },
                { fieldType: "EMAIL", fieldValue: "rohan.rec@example.com" },
              ],
              customFields: [],
            },
          ],
          truncated: false,
          pagesFetched: 1,
        };
      },
    });

    assert.equal(summary.accountBackfill.accountsChecked, 2);
    assert.equal(summary.accountBackfill.accountsFailed, 1);
    assert.equal(summary.accountBackfill.leadsFetched, 1);
    assert.equal(summary.accountBackfill.leadsNewlyStaged, 1);
    assert.equal(summary.accountBackfill.haltedConnections, 0);
    assert.ok(summary.metadataBackfill.updated >= 1);

    // Child account 2 should have accessibilityError isolated while MCC connection stays connected
    const [acc2] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, TEST_ACC_2_ID))
      .limit(1);
    assert.ok(acc2?.metadata?.includes("accessibilityError"));

    const [conn] = await db
      .select({ status: adPlatformConnections.status })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, TEST_CONN_ID))
      .limit(1);
    assert.equal(conn?.status, "connected");
  });

  it("requeues failed Google sync jobs via retryGoogleSyncJobs and exposes health metrics", async () => {
    const failedJobId = crypto.randomUUID();
    const now = new Date();
    await db.insert(adSyncJobs).values({
      id: failedJobId,
      platform: "google",
      jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
      status: "failed",
      retryCount: 3,
      errorMessage: "GOOGLE_ADS_RATE_LIMITED: RESOURCE_EXHAUSTED",
      metadata: JSON.stringify({
        connectionId: TEST_CONN_ID,
        externalLeadId: "glead_failed_retry_test",
      }),
      createdAt: now,
      updatedAt: now,
    });

    const healthBefore = await getGoogleConnectionHealth({
      ownershipType: "client",
      customerId: TEST_CLIENT_ID,
    });
    assert.equal(healthBefore.connectionId, TEST_CONN_ID);
    assert.equal(healthBefore.accounts.selectedCount, 2);
    assert.equal(healthBefore.accounts.inaccessibleCount, 1);
    assert.ok(healthBefore.jobs.failed >= 1);
    assert.ok(
      healthBefore.jobs.recentFailed.some(
        (j) => j.id === failedJobId && j.errorOrigin === "google_api"
      )
    );

    const retried = await retryGoogleSyncJobs(TEST_USER_ID, {
      mode: "single",
      jobId: failedJobId,
      limit: 1,
      runImmediately: false,
    });
    assert.equal(retried.requeuedCount, 1);
    assert.deepEqual(retried.jobIds, [failedJobId]);

    const [requeuedJob] = await db
      .select({ status: adSyncJobs.status, retryCount: adSyncJobs.retryCount })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, failedJobId))
      .limit(1);
    assert.equal(requeuedJob?.status, "pending");
    assert.equal(requeuedJob?.retryCount, 0);
  });
});
