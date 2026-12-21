import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  activities,
  adCampaignAssignments,
  adCampaigns,
  adIncomingLeads,
  adWebhookEvents,
  auditLogs,
  leadStages,
  leads,
  notifications,
  roles,
  users,
} from "@/db/schema";
import {
  GET as googleMockGet,
  POST as googleMockPost,
} from "@/app/api/integrations/google/mock/route";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "../constants";
import {
  discoverGoogleAccounts,
  saveSelectedGoogleAccounts,
} from "./google-discovery.service";
import { processPendingGoogleLeadProcessingJobs } from "./google-lead-processing.service";
import { processPendingGoogleLeadRetrievalJobs } from "./google-lead-retrieval.service";
import {
  completeGoogleOAuthCallback,
  createGoogleAuthSession,
} from "./google-oauth.service";
import { syncGoogleMetadata } from "./google-sync.service";
import {
  getGoogleMockServerCredentials,
  resetGoogleMockRuntimeState,
  setGoogleMockScenario,
} from "./__mocks__/google-mock-config";
import { resetMockGoogleEnvironment } from "./__mocks__/google-mock-control.service";
import { dispatchMockGoogleWebhookToHandler } from "./__mocks__/google-webhook.simulator";

const TEST_ROLE_ID = 999020;
const TEST_ADMIN_ID = "test-google-mock-admin-1";
const TEST_REP_A_ID = "test-google-mock-rep-a";
const TEST_REP_B_ID = "test-google-mock-rep-b";
const TEST_EXISTING_CRM_LEAD_ID = "test-google-mock-existing-crm-lead";
const TEST_REAL_NON_MOCK_LEAD_ID = "test-google-mock-real-non-mock-lead";

let originalMockEnv: string | undefined;
let originalGoogleMockEnv: string | undefined;
let originalClientId: string | undefined;
let originalClientSecret: string | undefined;
let originalRedirectUri: string | undefined;
let originalMccId: string | undefined;
let originalWebhookSecret: string | undefined;
let originalEncKey: string | undefined;
let defaultStageId: number;

async function cleanupAll() {
  await resetMockGoogleEnvironment();

  await db
    .delete(adCampaignAssignments)
    .where(inArray(adCampaignAssignments.userId, [TEST_REP_A_ID, TEST_REP_B_ID]));

  await db
    .delete(leads)
    .where(
      inArray(leads.id, [TEST_EXISTING_CRM_LEAD_ID, TEST_REAL_NON_MOCK_LEAD_ID])
    );

  const extraLeads = await db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.createdById, TEST_ADMIN_ID));
  if (extraLeads.length > 0) {
    const ids = extraLeads.map((l) => l.id);
    await db.delete(notifications).where(inArray(notifications.referenceId, ids));
    await db.delete(activities).where(inArray(activities.leadId, ids));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, ids));
    await db.delete(leads).where(inArray(leads.id, ids));
  }

  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_ADMIN_ID));
  await db
    .delete(users)
    .where(inArray(users.id, [TEST_ADMIN_ID, TEST_REP_A_ID, TEST_REP_B_ID]));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Google Ads Mock E2E Integration", { concurrency: 1 }, () => {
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
    defaultStageId = stage.id;

    await cleanupAll();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Google Mock Role",
      code: "test_google_mock_role",
    });

    await db.insert(users).values([
      {
        id: TEST_ADMIN_ID,
        name: "Test Google Mock Admin",
        email: "google.mock.admin@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_REP_A_ID,
        name: "Test Google Rep A",
        email: "google.mock.repa@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_REP_B_ID,
        name: "Test Google Rep B",
        email: "google.mock.repb@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
    ]);

    await db.insert(leads).values([
      {
        id: TEST_EXISTING_CRM_LEAD_ID,
        name: "Pre-existing Google CRM Contact",
        phone: "+91 98800 99112",
        email: "ananya.sharma@example.in",
        source: "website",
        stageId: defaultStageId,
        createdById: TEST_ADMIN_ID,
      },
      {
        id: TEST_REAL_NON_MOCK_LEAD_ID,
        name: "Non-Mock Production-Style Google Lead",
        phone: "+91 98888 66666",
        email: "nonmock.google@ahs-test.invalid",
        source: "referral",
        stageId: defaultStageId,
        createdById: TEST_REP_A_ID,
      },
    ]);
  });

  after(async () => {
    await new Promise((r) => setTimeout(r, 250));
    await cleanupAll();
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

  it("enforces mock mode gating (404 when disabled) and auth on /api/integrations/google/mock", async () => {
    const prev = process.env.ADS_MOCK_MODE;
    process.env.ADS_MOCK_MODE = "false";
    const resDisabled = await googleMockGet(
      new NextRequest("http://localhost:3000/api/integrations/google/mock"),
      { params: Promise.resolve({}) }
    );
    assert.equal(resDisabled.status, 404);

    process.env.ADS_MOCK_MODE = "true";
    const resUnauth = await googleMockPost(
      new NextRequest("http://localhost:3000/api/integrations/google/mock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "seed_mock_data" }),
      }),
      { params: Promise.resolve({}) }
    );
    assert.equal(resUnauth.status, 401);
    process.env.ADS_MOCK_MODE = prev;
  });

  it("enforces RBAC permissions for SuperAdmin vs Sales Manager vs Salesperson", () => {
    const rep: AuthenticatedUserPayload = {
      id: TEST_REP_A_ID,
      name: "Rep",
      email: "rep@test.invalid",
      role: { name: "Salesperson", code: "sales_rep" },
      permissions: ["leads:view"],
    };
    const manager: AuthenticatedUserPayload = {
      id: "mgr",
      name: "Mgr",
      email: "mgr@test.invalid",
      role: { name: "Sales Manager", code: "sales_manager" },
      permissions: [ADVERTISING_PERMISSIONS.VIEW],
    };
    const superAdmin: AuthenticatedUserPayload = {
      id: TEST_ADMIN_ID,
      name: "Admin",
      email: "admin@test.invalid",
      role: { name: "SuperAdmin", code: "super_admin" },
      permissions: [],
    };

    assert.throws(
      () => assertUserPermission(rep, ADVERTISING_PERMISSIONS.VIEW),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.throws(
      () => assertUserPermission(manager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });

  it("runs complete OAuth, MCC discovery, INR metadata sync, webhook verification, lead pipeline, and reset isolation", async () => {
    setGoogleMockScenario("healthy");
    const scope = { ownershipType: "ahs" as const, customerId: null };

    // 1. OAuth Connect -> Callback
    const { authUrl, encryptedStateCookie } = await createGoogleAuthSession(
      TEST_ADMIN_ID,
      scope
    );
    const parsedAuthUrl = new URL(authUrl);
    assert.equal(parsedAuthUrl.pathname, "/api/integrations/google/callback");
    const code = parsedAuthUrl.searchParams.get("code") ?? undefined;
    const state = parsedAuthUrl.searchParams.get("state") ?? undefined;
    assert.ok(code && state);

    const connection = await completeGoogleOAuthCallback({
      rawQuery: { code, state },
      encryptedStateCookie,
      currentUserId: TEST_ADMIN_ID,
      ownershipScope: scope,
    });
    assert.equal(connection.status, "connected");
    const connMeta = JSON.parse(connection.metadata ?? "{}") as { isMock?: boolean };
    assert.equal(connMeta.isMock, true);

    // 2. MCC Discovery & Save Selection (only selectable child accounts)
    const discovered = await discoverGoogleAccounts(scope);
    assert.equal(discovered.mcc.customerId, "1002003000");
    assert.ok(discovered.accounts.length >= 2);

    const accessibleIds = discovered.accounts
      .filter((a) => a.selectable && !a.manager)
      .map((a) => a.externalAccountId);
    assert.deepEqual(accessibleIds.sort(), ["2003004001", "2003004002"]);

    await saveSelectedGoogleAccounts(TEST_ADMIN_ID, scope, {
      selectedAccountIds: accessibleIds,
      expectedRevision: discovered.revision,
    });

    // 3. Metadata Sync (3 campaigns in INR paise, 3 ad groups, 2 ads, 2 lead forms)
    const syncRes = await syncGoogleMetadata(TEST_ADMIN_ID, scope);
    assert.equal(syncRes.summary.campaignsUpserted, 3);
    assert.equal(syncRes.summary.adGroupsUpserted, 3);
    assert.equal(syncRes.summary.adsUpserted, 2);
    assert.equal(syncRes.summary.leadFormsUpserted, 2);

    const [camp1] = await db
      .select({ id: adCampaigns.id, dailyBudgetPaise: adCampaigns.dailyBudgetPaise })
      .from(adCampaigns)
      .where(eq(adCampaigns.externalCampaignId, "3001001"));
    const [camp2] = await db
      .select({ id: adCampaigns.id, dailyBudgetPaise: adCampaigns.dailyBudgetPaise })
      .from(adCampaigns)
      .where(eq(adCampaigns.externalCampaignId, "3002001"));
    assert.ok(camp1 && camp2);
    // 2,500,000,000 micros = ₹2,500 = 250,000 paise
    assert.equal(camp1.dailyBudgetPaise, 250_000);
    // 3,500,000,000 micros = ₹3,500 = 350,000 paise
    assert.equal(camp2.dailyBudgetPaise, 350_000);

    await db.insert(adCampaignAssignments).values([
      {
        id: crypto.randomUUID(),
        campaignId: camp1.id,
        method: "single",
        userId: TEST_REP_A_ID,
        allocatedPercentage: 100,
        isActive: true,
      },
      {
        id: crypto.randomUUID(),
        campaignId: camp2.id,
        method: "single",
        userId: TEST_REP_B_ID,
        allocatedPercentage: 100,
        isActive: true,
      },
    ]);

    // 4. Negative webhook google_key test
    const invalidKeyRes = await dispatchMockGoogleWebhookToHandler({
      leadId: "glead_mock_01_complete",
      googleKey: "wrong_google_webhook_key",
    });
    assert.equal(invalidKeyRes.status, 401);

    // 5. Test-flagged webhook event (is_test: true) -> ignored without queuing retrieval
    const testLeadRes = await dispatchMockGoogleWebhookToHandler({
      leadId: "glead_mock_03_test_flag",
      isTest: true,
    });
    assert.equal(testLeadRes.status, 200);
    const [testWhEvent] = await db
      .select({ status: adWebhookEvents.status })
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.externalLeadId, "glead_mock_03_test_flag"));
    assert.equal(testWhEvent?.status, "ignored");

    // 6. Valid lead webhooks -> retrieval -> processing -> CRM Lead + Dedup + Attribution
    const resLead1 = await dispatchMockGoogleWebhookToHandler({
      leadId: "glead_mock_01_complete",
    });
    const resLead2 = await dispatchMockGoogleWebhookToHandler({
      leadId: "glead_mock_02_duplicate_phone",
    });
    const resLead5 = await dispatchMockGoogleWebhookToHandler({
      leadId: "glead_mock_05_campaign_b",
    });
    assert.equal(resLead1.status, 200);
    assert.equal(resLead2.status, 200);
    assert.equal(resLead5.status, 200);

    const retrievalSummary = await processPendingGoogleLeadRetrievalJobs({
      limit: 10,
      triggeredByUserId: TEST_ADMIN_ID,
    });
    assert.equal(retrievalSummary.succeeded, 3);

    let processedCount = 0;
    let duplicateCount = 0;
    for (let i = 0; i < 5; i++) {
      const batch = await processPendingGoogleLeadProcessingJobs({
        limit: 1,
        triggeredByUserId: TEST_ADMIN_ID,
      });
      processedCount += batch.processed;
      duplicateCount += batch.duplicates;
      if (batch.claimed === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(processedCount, 2);
    assert.equal(duplicateCount, 1);

    const [incoming1] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.externalLeadId, "glead_mock_01_complete"));
    assert.equal(incoming1?.status, "processed");
    assert.ok(incoming1?.crmLeadId);

    const [crmLead1] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, incoming1.crmLeadId));
    assert.equal(crmLead1?.name, "Rohan Kulkarni");
    assert.equal(crmLead1?.ownerId, TEST_REP_A_ID);

    const [incoming5] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.externalLeadId, "glead_mock_05_campaign_b"));
    assert.equal(incoming5?.status, "processed");
    assert.ok(incoming5?.crmLeadId);

    const [crmLead5] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, incoming5.crmLeadId));
    assert.equal(crmLead5?.name, "Vikram Reddy");
    assert.equal(crmLead5?.ownerId, TEST_REP_B_ID);

    const [incomingDup] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.externalLeadId, "glead_mock_02_duplicate_phone"));
    assert.equal(incomingDup?.status, "duplicate_detected");
    assert.equal(incomingDup?.duplicateOfLeadId, TEST_EXISTING_CRM_LEAD_ID);

    // 7. Allow fire-and-forget notification writes to settle, then verify reset isolation
    await new Promise((r) => setTimeout(r, 200));
    const resetStats = await resetMockGoogleEnvironment();
    assert.equal(resetStats.deletedConnections, 1);
    assert.equal(resetStats.deletedIncomingLeads, 3);

    const [nonMockLead] = await db
      .select({ id: leads.id })
      .from(leads)
      .where(eq(leads.id, TEST_REAL_NON_MOCK_LEAD_ID));
    assert.ok(nonMockLead, "Non-mock CRM lead must be preserved after mock reset");
  });
});
