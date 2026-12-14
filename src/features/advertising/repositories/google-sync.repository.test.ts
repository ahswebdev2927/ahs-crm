import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  adAds,
  adCampaigns,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  roles,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { GOOGLE_SYNC_JOB_TYPE } from "../constants/google.constants";
import {
  acquireGoogleSyncJobLock,
  appendGoogleSyncLog,
  archiveDisconnectedGoogleAssetsMetadata,
  finalizeGoogleSyncJob,
  findConnectedGoogleSyncTargets,
  findGoogleAdvertisingHierarchy,
  findLatestGoogleSyncJob,
  renewGoogleSyncJobLease,
  updateGoogleSyncAccountAccessibility,
  upsertGoogleAccountHierarchy,
} from "./google-sync.repository";

const TEST_ROLE_ID = 999036;
const TEST_USER_ID = "test-google-sync-repo-user-1";
const TEST_CONN_ID = "test-google-sync-repo-conn-1";
const TEST_ACC_INR_ID = "test-google-sync-repo-acc-inr";
const TEST_ACC_USD_ID = "test-google-sync-repo-acc-usd";
const TEST_ACC_DISC_ID = "test-google-sync-repo-acc-disc";

async function cleanupFixtures() {
  await db
    .delete(adSyncJobs)
    .where(and(eq(adSyncJobs.platform, "google"), eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE)));
  await db.delete(adPlatformAccounts).where(eq(adPlatformAccounts.connectionId, TEST_CONN_ID));
  await db.delete(adPlatformConnections).where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Ads Sync Repository", () => {
  before(async () => {
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Google Repo Role",
      code: "test_google_sync_repo_role",
      description: "Test role for Google sync repository",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Google Sync Repo Admin",
      email: "google-sync-repo@test.local",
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
      accessToken: "encrypted-placeholder",
      refreshToken: "encrypted-refresh",
      metadata: JSON.stringify({
        ownershipType: "ahs",
        mccCustomerId: "1234567890",
        mccDescriptiveName: "AHS Test MCC",
        googleUserEmail: "mcc@ahs.example",
        googleUserSubject: "sub-repo",
        grantedScopes: ["https://www.googleapis.com/auth/adwords"],
        tokenType: "offline_oauth2",
        hasRefreshToken: true,
        lastTokenRefreshAt: 1000,
        lastHealthCheckAt: 1000,
      }),
      connectedById: TEST_USER_ID,
    });

    await db.insert(adPlatformAccounts).values([
      {
        id: TEST_ACC_INR_ID,
        connectionId: TEST_CONN_ID,
        platform: "google",
        assetType: "ad_account",
        externalAccountId: "1112223334",
        externalBusinessId: "1234567890",
        businessName: "AHS Test MCC",
        name: "AHS India Search",
        currency: "INR",
        timezone: "Asia/Kolkata",
        status: "connected",
        metadata: JSON.stringify({
          resourceName: "customers/1112223334",
          mccCustomerId: "1234567890",
          level: 1,
          manager: false,
          accountStatus: "ENABLED",
          testAccount: true,
          directAccessible: true,
          accessibleViaMcc: true,
          lastVerifiedAt: 1000,
          accessibilityError: null,
        }),
      },
      {
        id: TEST_ACC_USD_ID,
        connectionId: TEST_CONN_ID,
        platform: "google",
        assetType: "ad_account",
        externalAccountId: "5556667778",
        externalBusinessId: "1234567890",
        businessName: "AHS Test MCC",
        name: "AHS Global USD",
        currency: "USD",
        timezone: "America/New_York",
        status: "connected",
      },
      {
        id: TEST_ACC_DISC_ID,
        connectionId: TEST_CONN_ID,
        platform: "google",
        assetType: "ad_account",
        externalAccountId: "9998887776",
        externalBusinessId: "1234567890",
        businessName: "AHS Test MCC",
        name: "AHS Disconnected",
        currency: "INR",
        timezone: "Asia/Kolkata",
        status: "disconnected",
      },
    ]);
  });

  after(async () => {
    await cleanupFixtures();
  });

  it("finds connected targets, updates accessibility errors, and manages sync job lease locks", async () => {
    const targets = await findConnectedGoogleSyncTargets(TEST_CONN_ID);
    assert.equal(targets.length, 2);
    assert.deepEqual(
      targets.map((t) => t.externalAccountId).sort(),
      ["1112223334", "5556667778"]
    );

    await updateGoogleSyncAccountAccessibility({
      accountId: TEST_ACC_INR_ID,
      connectionId: TEST_CONN_ID,
      accessibilityError: "Temporary permission warning",
      syncedAt: 12345,
    });
    const [updatedAcc] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, TEST_ACC_INR_ID));
    assert.equal(JSON.parse(updatedAcc.metadata!).accessibilityError, "Temporary permission warning");

    const lock1 = await acquireGoogleSyncJobLock({
      connectionId: TEST_CONN_ID,
      triggeredByUserId: TEST_USER_ID,
      lockOwnerId: "owner-1",
      leaseTtlMs: 60_000,
    });
    assert.equal(lock1.recoveredStaleLock, false);

    await assert.rejects(
      () =>
        acquireGoogleSyncJobLock({
          connectionId: TEST_CONN_ID,
          triggeredByUserId: TEST_USER_ID,
          lockOwnerId: "owner-2",
          leaseTtlMs: 60_000,
        }),
      (err: unknown) => err instanceof AppError && err.errorCode === "GOOGLE_SYNC_IN_PROGRESS"
    );

    const renewed = await renewGoogleSyncJobLease(lock1.jobId, "owner-1", 60_000);
    assert.equal(renewed, true);

    await appendGoogleSyncLog(lock1.jobId, "info", "Sync step executed");
    await finalizeGoogleSyncJob({
      jobId: lock1.jobId,
      lockOwnerId: "owner-1",
      status: "completed",
      metadata: { accountsProcessed: 2 },
    });

    const latest = await findLatestGoogleSyncJob();
    assert.ok(latest);
    assert.equal(latest.id, lock1.jobId);
    assert.equal(latest.status, "completed");
    assert.equal(latest.logs.length, 1);

    // Stale running lock recovery
    const expiredJobId = "stale-google-job-1";
    await db.insert(adSyncJobs).values({
      id: expiredJobId,
      platform: "google",
      jobType: GOOGLE_SYNC_JOB_TYPE,
      status: "running",
      lockOwnerId: "dead-owner",
      startedAt: new Date(Date.now() - 600_000),
      leaseExpiresAt: new Date(Date.now() - 10_000),
    });

    const lock2 = await acquireGoogleSyncJobLock({
      connectionId: TEST_CONN_ID,
      triggeredByUserId: TEST_USER_ID,
      lockOwnerId: "owner-3",
      leaseTtlMs: 60_000,
    });
    assert.equal(lock2.recoveredStaleLock, true);

    const [recoveredRow] = await db
      .select({ status: adSyncJobs.status })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, expiredJobId));
    assert.equal(recoveredRow.status, "failed");

    await finalizeGoogleSyncJob({
      jobId: lock2.jobId,
      lockOwnerId: "owner-3",
      status: "completed",
      metadata: {},
    });
  });

  it("upserts hierarchy idempotently, links unambiguous lead forms, handles INR/USD budgets, and soft-archives safely", async () => {
    const res1 = await upsertGoogleAccountHierarchy({
      accountId: TEST_ACC_INR_ID,
      accountCurrency: "INR",
      leadFormAssets: [
        {
          id: "5001",
          resourceName: "customers/1112223334/assets/5001",
          name: "Solar Inquiry Form",
          businessName: "AHS Solar",
          headline: "Get Solar Quote",
          description: "Fast estimate",
          callToActionType: "GET_QUOTE",
          callToActionDescription: null,
          privacyPolicyUrl: "https://ahs.example/privacy",
          postSubmitHeadline: null,
          postSubmitDescription: null,
          fields: [{ inputType: "FULL_NAME" }, { inputType: "PHONE_NUMBER" }],
          customQuestions: [],
          deliveryMethods: [{ type: "WEBHOOK", hasWebhook: true, webhookHost: "crm.ahs.example" }],
        },
        {
          id: "5002",
          resourceName: "customers/1112223334/assets/5002",
          name: "AMC Inquiry Form",
          businessName: "AHS Services",
          headline: "Book AMC",
          description: null,
          callToActionType: "LEARN_MORE",
          callToActionDescription: null,
          privacyPolicyUrl: null,
          postSubmitHeadline: null,
          postSubmitDescription: null,
          fields: [{ inputType: "FULL_NAME" }],
          customQuestions: [],
          deliveryMethods: [],
        },
      ],
      campaignLeadFormLinks: [
        {
          resourceName: "customers/1112223334/campaignAssets/1001~5001~LEAD_FORM",
          campaignId: "1001",
          assetId: "5001",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
        },
        {
          resourceName: "customers/1112223334/campaignAssets/1002~5001~LEAD_FORM",
          campaignId: "1002",
          assetId: "5001",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
        },
        {
          resourceName: "customers/1112223334/campaignAssets/1002~5002~LEAD_FORM",
          campaignId: "1002",
          assetId: "5002",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
        },
      ],
      customerLeadFormLinks: [],
      campaigns: [
        {
          id: "1001",
          resourceName: "customers/1112223334/campaigns/1001",
          name: "Solar Search",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
          advertisingChannelType: "SEARCH",
          advertisingChannelSubType: null,
          startTime: null,
          stopTime: null,
          budgetId: "2001",
          budgetResourceName: "customers/1112223334/campaignBudgets/2001",
          amountMicros: 500_000_000,
          totalAmountMicros: null,
          budgetPeriod: "DAILY",
        },
        {
          id: "1002",
          resourceName: "customers/1112223334/campaigns/1002",
          name: "Multi-Form PMax",
          status: "PAUSED",
          primaryStatus: "PAUSED",
          advertisingChannelType: "PERFORMANCE_MAX",
          advertisingChannelSubType: null,
          startTime: null,
          stopTime: null,
          budgetId: "2002",
          budgetResourceName: null,
          amountMicros: 800_000_000,
          totalAmountMicros: null,
          budgetPeriod: "DAILY",
        },
      ],
      adGroups: [
        {
          id: "3001",
          resourceName: "customers/1112223334/adGroups/3001",
          campaignId: "1001",
          campaignResourceName: "customers/1112223334/campaigns/1001",
          name: "Solar Commercial",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
          type: "SEARCH_STANDARD",
        },
        {
          id: "3002",
          resourceName: "customers/1112223334/adGroups/3002",
          campaignId: "1002",
          campaignResourceName: "customers/1112223334/campaigns/1002",
          name: "PMax Asset Group",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
          type: "SEARCH_STANDARD",
        },
      ],
      ads: [
        {
          id: "4001",
          adGroupId: "3001",
          adGroupResourceName: "customers/1112223334/adGroups/3001",
          campaignId: "1001",
          adGroupAdResourceName: "customers/1112223334/adGroupAds/3001~4001",
          adResourceName: "customers/1112223334/ads/4001",
          name: "Commercial Solar RSA",
          explicitName: null,
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
          adType: "RESPONSIVE_SEARCH_AD",
          finalUrls: ["https://ahs.example/solar"],
        },
        {
          id: "4002",
          adGroupId: "3002",
          adGroupResourceName: "customers/1112223334/adGroups/3002",
          campaignId: "1002",
          adGroupAdResourceName: "customers/1112223334/adGroupAds/3002~4002",
          adResourceName: null,
          name: "PMax Ad #4002",
          explicitName: null,
          status: "ENABLED",
          primaryStatus: null,
          adType: "PERFORMANCE_MAX_AD",
          finalUrls: [],
        },
      ],
      completeFlags: {
        campaignsComplete: true,
        adGroupsComplete: true,
        adsComplete: true,
        leadFormsComplete: true,
      },
    });

    assert.equal(res1.campaignsUpserted, 2);
    assert.equal(res1.adGroupsUpserted, 2);
    assert.equal(res1.adsUpserted, 2);
    assert.equal(res1.leadFormsUpserted, 2);

    const [camp1] = await db
      .select()
      .from(adCampaigns)
      .where(and(eq(adCampaigns.accountId, TEST_ACC_INR_ID), eq(adCampaigns.externalCampaignId, "1001")));
    assert.equal(camp1.dailyBudgetPaise, 50_000);

    const [ad1] = await db
      .select()
      .from(adAds)
      .where(eq(adAds.externalAdId, "4001"));
    const [ad2] = await db
      .select()
      .from(adAds)
      .where(eq(adAds.externalAdId, "4002"));
    assert.ok(ad1.leadFormId, "Single unambiguous campaign form should link ad_ads.leadFormId");
    assert.equal(ad2.leadFormId, null, "Ambiguous multi-form campaign should leave ad_ads.leadFormId null");

    // Non-INR account keeps dailyBudgetPaise null
    await upsertGoogleAccountHierarchy({
      accountId: TEST_ACC_USD_ID,
      accountCurrency: "USD",
      leadFormAssets: [],
      campaignLeadFormLinks: [],
      customerLeadFormLinks: [],
      campaigns: [
        {
          id: "1099",
          resourceName: "customers/5556667778/campaigns/1099",
          name: "US Brand",
          status: "ENABLED",
          primaryStatus: null,
          advertisingChannelType: "SEARCH",
          advertisingChannelSubType: null,
          startTime: null,
          stopTime: null,
          budgetId: null,
          budgetResourceName: null,
          amountMicros: 500_000_000,
          totalAmountMicros: null,
          budgetPeriod: "DAILY",
        },
      ],
      adGroups: [],
      ads: [],
      completeFlags: {
        campaignsComplete: true,
        adGroupsComplete: true,
        adsComplete: true,
        leadFormsComplete: true,
      },
    });
    const [usdCamp] = await db
      .select()
      .from(adCampaigns)
      .where(and(eq(adCampaigns.accountId, TEST_ACC_USD_ID), eq(adCampaigns.externalCampaignId, "1099")));
    assert.equal(usdCamp.dailyBudgetPaise, null);
    assert.equal(JSON.parse(usdCamp.metadata!).amountMicros, 500_000_000);

    // Truncated sync must NOT archive missing entities
    const truncatedRes = await upsertGoogleAccountHierarchy({
      accountId: TEST_ACC_INR_ID,
      accountCurrency: "INR",
      leadFormAssets: [],
      campaignLeadFormLinks: [],
      customerLeadFormLinks: [],
      campaigns: [
        {
          id: "1001",
          resourceName: "customers/1112223334/campaigns/1001",
          name: "Solar Search Renamed",
          status: "PAUSED",
          primaryStatus: "PAUSED",
          advertisingChannelType: "SEARCH",
          advertisingChannelSubType: null,
          startTime: null,
          stopTime: null,
          budgetId: "2001",
          budgetResourceName: null,
          amountMicros: 600_000_000,
          totalAmountMicros: null,
          budgetPeriod: "DAILY",
        },
      ],
      adGroups: [],
      ads: [],
      completeFlags: {
        campaignsComplete: false,
        adGroupsComplete: true,
        adsComplete: true,
        leadFormsComplete: false,
      },
    });
    assert.equal(truncatedRes.archivedCampaigns, 0);
    assert.equal(truncatedRes.archivedLeadForms, 0);

    const [camp1After] = await db
      .select()
      .from(adCampaigns)
      .where(eq(adCampaigns.id, camp1.id));
    assert.equal(camp1After.name, "Solar Search Renamed");
    assert.equal(camp1After.dailyBudgetPaise, 60_000);

    // Complete sync archives missing campaign 1002 and preserves camp1.id
    const completeArchiveRes = await upsertGoogleAccountHierarchy({
      accountId: TEST_ACC_INR_ID,
      accountCurrency: "INR",
      leadFormAssets: [],
      campaignLeadFormLinks: [],
      customerLeadFormLinks: [],
      campaigns: [
        {
          id: "1001",
          resourceName: "customers/1112223334/campaigns/1001",
          name: "Solar Search Renamed",
          status: "ENABLED",
          primaryStatus: "ELIGIBLE",
          advertisingChannelType: "SEARCH",
          advertisingChannelSubType: null,
          startTime: null,
          stopTime: null,
          budgetId: "2001",
          budgetResourceName: null,
          amountMicros: 600_000_000,
          totalAmountMicros: null,
          budgetPeriod: "DAILY",
        },
      ],
      adGroups: [],
      ads: [],
      completeFlags: {
        campaignsComplete: true,
        adGroupsComplete: true,
        adsComplete: true,
        leadFormsComplete: true,
      },
    });
    assert.equal(completeArchiveRes.archivedCampaigns, 1);
    assert.equal(completeArchiveRes.archivedAdGroups, 2);
    assert.equal(completeArchiveRes.archivedAds, 2);
    assert.equal(completeArchiveRes.archivedLeadForms, 2);

    // Disconnected account archival
    await db.insert(adCampaigns).values({
      id: "disc-camp-1",
      accountId: TEST_ACC_DISC_ID,
      platform: "google",
      externalCampaignId: "9001",
      name: "Old Disconnected Camp",
      status: "ENABLED",
    });
    await archiveDisconnectedGoogleAssetsMetadata(TEST_CONN_ID);
    const [discCamp] = await db
      .select({ status: adCampaigns.status })
      .from(adCampaigns)
      .where(eq(adCampaigns.id, "disc-camp-1"));
    assert.equal(discCamp.status, "ARCHIVED");

    // Hierarchy read DTO
    const hierarchy = await findGoogleAdvertisingHierarchy(TEST_CONN_ID);
    assert.equal(hierarchy.mccCustomerId, "1234567890");
    assert.equal(hierarchy.mccDescriptiveName, "AHS Test MCC");
    assert.ok(hierarchy.accounts.length >= 2);
    const inrAccountDto = hierarchy.accounts.find((a) => a.id === TEST_ACC_INR_ID);
    assert.ok(inrAccountDto);
    assert.equal(inrAccountDto.formattedAccountId, "111-222-3334");
    assert.ok(inrAccountDto.campaigns.some((c) => c.externalCampaignId === "1001"));
  });
});
