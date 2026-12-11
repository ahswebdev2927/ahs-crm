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
  auditLogs,
  leadStages,
  leads,
  notifications,
  roles,
  users,
} from "@/db/schema";
import { GET as mockGet, POST as mockPost } from "@/app/api/integrations/meta/mock/route";
import { GET as webhookVerifyGet } from "@/app/api/webhooks/meta/route";
import { ADVERTISING_PERMISSIONS } from "../constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { AppError } from "@/lib/errors/AppError";
import {
  completeMetaOAuthCallback,
  createMetaAuthSession,
} from "./meta-oauth.service";
import {
  discoverMetaAssets,
  saveSelectedMetaAssets,
} from "./meta-discovery.service";
import { syncMetaMetadata } from "./meta-sync.service";
import { processPendingMetaLeadRetrievalJobs } from "./meta-lead-retrieval.service";
import { processPendingMetaLeadProcessingJobs } from "./meta-lead-processing.service";
import { COMPREHENSIVE_META_LEADS } from "./__mocks__/meta-lead-fixtures";
import {
  getMetaMockServerCredentials,
  resetMetaMockRuntimeState,
  setMetaMockScenario,
} from "./__mocks__/meta-mock-config";
import { resetMockMetaEnvironment } from "./__mocks__/meta-mock-control.service";
import { dispatchMockWebhookToHandler } from "./__mocks__/meta-webhook.simulator";

const TEST_ROLE_ID = 999010;
const TEST_ADMIN_ID = "test-meta-210-admin-1";
const TEST_REP_A_ID = "test-meta-210-rep-a";
const TEST_REP_B_ID = "test-meta-210-rep-b";
const TEST_EXISTING_CRM_LEAD_ID = "test-meta-210-existing-crm-lead";
const TEST_REAL_NON_MOCK_LEAD_ID = "test-meta-210-real-non-mock-lead";

let originalMockEnv: string | undefined;
let originalAppId: string | undefined;
let originalAppSecret: string | undefined;
let originalVerifyToken: string | undefined;
let originalEncKey: string | undefined;
let defaultStageId: number;

async function cleanupAll() {
  await resetMockMetaEnvironment();

  await db
    .delete(adCampaignAssignments)
    .where(inArray(adCampaignAssignments.userId, [TEST_REP_A_ID, TEST_REP_B_ID]));

  await db
    .delete(leads)
    .where(
      inArray(leads.id, [TEST_EXISTING_CRM_LEAD_ID, TEST_REAL_NON_MOCK_LEAD_ID])
    );

  // Clean up any leftover mock-created leads by createdById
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

describe("Phase 2.10 — Comprehensive Meta Mock E2E Integration", { concurrency: 1 }, () => {
  before(async () => {
    originalMockEnv = process.env.META_MOCK_MODE;
    originalAppId = process.env.META_APP_ID;
    originalAppSecret = process.env.META_APP_SECRET;
    originalVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    originalEncKey = process.env.ENCRYPTION_KEY;

    process.env.META_MOCK_MODE = "true";
    const creds = getMetaMockServerCredentials();
    process.env.META_APP_ID = creds.appId;
    process.env.META_APP_SECRET = creds.appSecret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = creds.verifyToken;
    process.env.ENCRYPTION_KEY =
      process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.length >= 32
        ? process.env.ENCRYPTION_KEY
        : "0123456789abcdef0123456789abcdef";

    resetMetaMockRuntimeState();

    const [stage] = await db.select({ id: leadStages.id }).from(leadStages).limit(1);
    assert.ok(stage, "At least one lead stage must exist in database");
    defaultStageId = stage.id;

    await cleanupAll();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Meta 2.10 Role",
      code: "test_meta_210_role",
    });

    await db.insert(users).values([
      {
        id: TEST_ADMIN_ID,
        name: "Test Mock Admin",
        email: "mock.admin.210@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_REP_A_ID,
        name: "Test Sales Rep A",
        email: "mock.repa.210@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_REP_B_ID,
        name: "Test Sales Rep B",
        email: "mock.repb.210@ahs-test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
    ]);

    // Seed an existing CRM lead to test duplicate matching (leadgen_mock_13_existing_crm_dup)
    // and an unrelated non-mock lead to verify reset isolation.
    await db.insert(leads).values([
      {
        id: TEST_EXISTING_CRM_LEAD_ID,
        name: "Pre-existing CRM Contact",
        phone: "+91 90000 19999",
        email: "existing.crm.mock@ahs-test.invalid",
        source: "website",
        stageId: defaultStageId,
        createdById: TEST_ADMIN_ID,
      },
      {
        id: TEST_REAL_NON_MOCK_LEAD_ID,
        name: "Non-Mock Production-Style Lead",
        phone: "+91 98888 77777",
        email: "nonmock.lead@ahs-test.invalid",
        source: "referral",
        stageId: defaultStageId,
        createdById: TEST_REP_A_ID,
      },
    ]);
  });

  after(async () => {
    await new Promise((r) => setTimeout(r, 250));
    await cleanupAll();
    process.env.META_MOCK_MODE = originalMockEnv;
    process.env.META_APP_ID = originalAppId;
    process.env.META_APP_SECRET = originalAppSecret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = originalVerifyToken;
    process.env.ENCRYPTION_KEY = originalEncKey;
    resetMetaMockRuntimeState();
  });

  it("enforces mock mode gating (404 when disabled or in production) and auth on HTTP routes", async () => {
    const prev = process.env.META_MOCK_MODE;
    process.env.META_MOCK_MODE = "false";
    const resDisabled = await mockGet(
      new NextRequest("http://localhost:3000/api/integrations/meta/mock"),
      { params: Promise.resolve({}) }
    );
    assert.equal(resDisabled.status, 404);

    process.env.META_MOCK_MODE = "true";
    const resUnauth = await mockPost(
      new NextRequest("http://localhost:3000/api/integrations/meta/mock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "seed_mock_data" }),
      }),
      { params: Promise.resolve({}) }
    );
    assert.equal(resUnauth.status, 401);
    process.env.META_MOCK_MODE = prev;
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
      assertUserPermission(manager, ADVERTISING_PERMISSIONS.VIEW)
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });

  it("verifies webhook GET handshake through the real route handler", async () => {
    const creds = getMetaMockServerCredentials();
    const url = `http://localhost:3000/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(creds.verifyToken)}&hub.challenge=mock_challenge_987`;
    const res = await webhookVerifyGet(new NextRequest(url), {
      params: Promise.resolve({}),
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "mock_challenge_987");
  });

  it("runs complete OAuth simulation, asset discovery, metadata sync, and all 16 synthetic leads end-to-end", async () => {
    setMetaMockScenario("healthy");
    const scope = { ownershipType: "ahs" as const, customerId: null };

    // 1. OAuth Connect -> Callback (Mock Mode redirects directly to callback with mock code)
    const { authUrl, encryptedStateCookie } = await createMetaAuthSession(
      TEST_ADMIN_ID,
      scope
    );
    const parsedAuthUrl = new URL(authUrl);
    assert.equal(parsedAuthUrl.pathname, "/api/integrations/meta/callback");
    const code = parsedAuthUrl.searchParams.get("code") ?? undefined;
    const state = parsedAuthUrl.searchParams.get("state") ?? undefined;
    assert.ok(code && state);

    const connection = await completeMetaOAuthCallback({
      rawQuery: { code, state },
      encryptedStateCookie,
      currentUserId: TEST_ADMIN_ID,
      ownershipScope: scope,
    });
    assert.equal(connection.status, "connected");
    const connMeta = JSON.parse(connection.metadata ?? "{}") as { isMock?: boolean };
    assert.equal(connMeta.isMock, true);

    // 2. Asset Discovery (1 business, 2 pages, 2 ad accounts) & Save Selection
    const discovered = await discoverMetaAssets(scope);
    assert.equal(discovered.businesses.length, 1);
    assert.equal(discovered.pages.length, 2);
    assert.equal(discovered.adAccounts.length, 2);

    await saveSelectedMetaAssets(TEST_ADMIN_ID, scope, {
      selectedPageIds: discovered.pages.map((p) => p.externalId),
      selectedAdAccountIds: discovered.adAccounts.map((a) => a.externalId),
      expectedRevision: discovered.revision,
    });

    // 3. Metadata Sync (3 campaigns, 4 adsets, 6 ads, 3 lead forms)
    const syncRes = await syncMetaMetadata(TEST_ADMIN_ID, scope);
    assert.equal(syncRes.summary.campaignsUpserted, 3);
    assert.equal(syncRes.summary.adSetsUpserted, 4);
    assert.equal(syncRes.summary.adsUpserted, 6);
    assert.equal(syncRes.summary.leadFormsUpserted, 3);

    // Configure campaign assignment rule for camp_ahs_mock_01 (100% to Rep A)
    // and camp_ahs_mock_02 (70/30 split between Rep A and Rep B)
    const [camp1] = await db
      .select({ id: adCampaigns.id })
      .from(adCampaigns)
      .where(eq(adCampaigns.externalCampaignId, "camp_ahs_mock_01"));
    const [camp2] = await db
      .select({ id: adCampaigns.id })
      .from(adCampaigns)
      .where(eq(adCampaigns.externalCampaignId, "camp_ahs_mock_02"));
    assert.ok(camp1 && camp2);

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
        method: "percentage",
        userId: TEST_REP_A_ID,
        allocatedPercentage: 70,
        isActive: true,
      },
      {
        id: crypto.randomUUID(),
        campaignId: camp2.id,
        method: "percentage",
        userId: TEST_REP_B_ID,
        allocatedPercentage: 30,
        isActive: true,
      },
    ]);

    // 4. Webhook negative security tests (invalid signature, missing signature, malformed JSON)
    const invalidSig = await dispatchMockWebhookToHandler({
      leadgenId: "leadgen_mock_01_complete",
      signatureOverride: "sha256=0000000000000000000000000000000000000000000000000000000000000000",
    });
    assert.ok(invalidSig.status === 401 || invalidSig.status === 403);

    const missingSig = await dispatchMockWebhookToHandler({
      leadgenId: "leadgen_mock_01_complete",
      signatureOverride: null,
    });
    assert.ok(missingSig.status === 401 || missingSig.status === 403);

    const malformed = await dispatchMockWebhookToHandler({
      rawBodyOverride: "{not_valid_json",
    });
    assert.equal(malformed.status, 400);

    // 5. Deliver all 16 comprehensive synthetic leads via signed webhook + duplicate delivery
    for (const lead of COMPREHENSIVE_META_LEADS) {
      const firstDelivery = await dispatchMockWebhookToHandler({
        leadgenId: lead.id,
      });
      assert.equal(firstDelivery.status, 200);
    }

    // Duplicate webhook delivery for leadgen_mock_01_complete must not duplicate jobs/leads
    const dupDelivery = await dispatchMockWebhookToHandler({
      leadgenId: "leadgen_mock_01_complete",
    });
    assert.equal(dupDelivery.status, 200);

    // 6. Execute real retrieval & CRM processing pipelines
    const retrievalRes = await processPendingMetaLeadRetrievalJobs({
      limit: 50,
      autoProcess: false,
    });
    assert.equal(retrievalRes.succeeded, COMPREHENSIVE_META_LEADS.length);

    let totalHandled = 0;
    for (let i = 0; i < 16; i++) {
      const batch = await processPendingMetaLeadProcessingJobs({ limit: 1 });
      totalHandled += batch.processed + batch.duplicates + batch.quarantined;
      if (batch.claimed === 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(totalHandled >= COMPREHENSIVE_META_LEADS.length);
    await new Promise((r) => setTimeout(r, 150));

    // 7. Verify incoming leads, CRM leads, attribution, notifications, activities, audit logs
    const stagedRows = await db
      .select()
      .from(adIncomingLeads)
      .where(
        inArray(
          adIncomingLeads.externalLeadId,
          COMPREHENSIVE_META_LEADS.map((l) => l.id)
        )
      );
    assert.equal(stagedRows.length, COMPREHENSIVE_META_LEADS.length);

    const completeRow = stagedRows.find(
      (r) => r.externalLeadId === "leadgen_mock_01_complete"
    );
    assert.ok(completeRow?.crmLeadId, "Complete lead should create a CRM lead");

    const [crmLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, completeRow.crmLeadId));
    assert.ok(crmLead);
    assert.equal(crmLead.name, "Aarav Mock Sharma");
    assert.equal(crmLead.ownerId, TEST_REP_A_ID);

    // Verify notification, activity timeline, and audit log for the created CRM lead
    const [notif] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.referenceId, crmLead.id));
    assert.ok(notif, "Assigned rep should receive a notification");

    const [activity] = await db
      .select()
      .from(activities)
      .where(eq(activities.leadId, crmLead.id));
    assert.ok(activity, "Activity timeline entry should be recorded");

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, crmLead.id));
    assert.ok(audit, "Audit log entry should be recorded");

    // Verify duplicate phone B and existing CRM dup were flagged rather than creating duplicates
    const dupPhoneBRow = stagedRows.find(
      (r) => r.externalLeadId === "leadgen_mock_12_dup_phone_b"
    );
    assert.equal(dupPhoneBRow?.status, "duplicate_detected");

    const existingDupRow = stagedRows.find(
      (r) => r.externalLeadId === "leadgen_mock_13_existing_crm_dup"
    );
    assert.equal(existingDupRow?.status, "duplicate_detected");

    // 8. Verify resetMockMetaEnvironment cleans mock records while preserving non-mock CRM lead
    const resetStats = await resetMockMetaEnvironment();
    assert.equal(resetStats.deletedConnections, 1);
    assert.equal(resetStats.deletedIncomingLeads, COMPREHENSIVE_META_LEADS.length);

    const [preservedLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, TEST_REAL_NON_MOCK_LEAD_ID));
    assert.ok(preservedLead, "Non-mock CRM lead must remain untouched after mock reset");
  });
});
