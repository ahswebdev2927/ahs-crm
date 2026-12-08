import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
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
  roles,
  users,
} from "@/db/schema";
import {
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_RECONCILIATION_JOB_TYPE,
} from "../constants/meta.constants";
import { MetaGraphError } from "../providers/meta/meta-graph.client";
import { backfillMissingIncomingLeadLinks } from "../repositories/meta-recovery.repository";
import {
  getMetaConnectionHealth,
  retryMetaSyncJobs,
  runMetaReconciliation,
} from "./meta-recovery.service";
import { encryptSecret } from "../utils/encryption";

const TEST_ROLE_ID = 999008;
const TEST_ADMIN_ID = "test-meta-rec-admin-1";
const TEST_CUSTOMER_ID = "test-meta-rec-cust-1";
const TEST_CONN_ID = "test-meta-rec-conn-1";
const TEST_PAGE_ID = "test-meta-rec-page-1";
const TEST_FORM_ID = "test-meta-rec-form-1";
const TEST_EXT_FORM_ID = "ext_form_rec_999";
const TEST_EXT_LEAD_ID = "leadgen_rec_01";
const TEST_FAILED_JOB_ID = "test-meta-rec-failed-job-1";
const TEST_BACKFILL_LEAD_ID = "leadgen_rec_backfill_02";

async function ensureEnv() {
  process.env.META_APP_ID = process.env.META_APP_ID || "1234567890";
  process.env.META_APP_SECRET = process.env.META_APP_SECRET || "test_meta_app_secret_12345";
  process.env.META_WEBHOOK_VERIFY_TOKEN =
    process.env.META_WEBHOOK_VERIFY_TOKEN || "test_verify_token_123";
  process.env.META_TOKEN_ENCRYPTION_KEY =
    process.env.META_TOKEN_ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef";
}

async function cleanup() {
  const incomingRows = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, [TEST_EXT_LEAD_ID, TEST_BACKFILL_LEAD_ID])
      )
    );

  const crmLeadIds = incomingRows
    .map((r) => r.crmLeadId)
    .filter((id): id is string => Boolean(id));

  if (crmLeadIds.length > 0) {
    await db.delete(activities).where(inArray(activities.leadId, crmLeadIds));
    await db.delete(leads).where(inArray(leads.id, crmLeadIds));
  }

  await db
    .delete(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, [TEST_EXT_LEAD_ID, TEST_BACKFILL_LEAD_ID])
      )
    );

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        inArray(adSyncJobs.jobType, [META_RECONCILIATION_JOB_TYPE])
      )
    );

  await db.delete(adSyncJobs).where(eq(adSyncJobs.id, TEST_FAILED_JOB_ID));
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adPlatformAccounts).where(eq(adPlatformAccounts.id, TEST_PAGE_ID));
  await db.delete(adPlatformConnections).where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_ADMIN_ID));
  await db.delete(users).where(eq(users.id, TEST_ADMIN_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.8 — Meta Synchronization and Recovery Service", () => {
  before(async () => {
    await ensureEnv();
    await cleanup();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test SuperAdmin 2.8",
      code: "super_admin_test_28",
      description: "Test role",
    });

    await db.insert(users).values({
      id: TEST_ADMIN_ID,
      name: "Meta Recovery Admin",
      email: "meta-rec-admin@test.invalid",
      passwordHash: "hash",
      roleId: TEST_ROLE_ID,
    });

    const [stage] = await db.select({ id: leadStages.id }).from(leadStages).limit(1);
    if (!stage) {
      await db.insert(leadStages).values({
        id: 1,
        name: "New Lead",
        code: "new",
        color: "#3b82f6",
        order: 1,
      });
    }

    await db.insert(customers).values({
      id: TEST_CUSTOMER_ID,
      name: "Meta Recovery Test Customer",
      phone: "9999988888",
      ownerId: TEST_ADMIN_ID,
    });

    await db.insert(adPlatformConnections).values({
      id: TEST_CONN_ID,
      platform: "meta",
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
      name: "AHS Meta Test Business",
      status: "connected",
      accessToken: encryptSecret("user_token_test"),
      connectedById: TEST_ADMIN_ID,
    });

    await db.insert(adPlatformAccounts).values({
      id: TEST_PAGE_ID,
      connectionId: TEST_CONN_ID,
      platform: "meta",
      assetType: "page",
      externalAccountId: "ext_page_rec_999",
      name: "AHS Test Page",
      status: "connected",
      accessToken: encryptSecret("page_token_test"),
    });

    await db.insert(adLeadForms).values({
      id: TEST_FORM_ID,
      accountId: TEST_PAGE_ID,
      platform: "meta",
      externalFormId: TEST_EXT_FORM_ID,
      name: "Solar Quote Form",
      status: "ACTIVE",
    });
  });

  after(async () => {
    await cleanup();
  });

  it("reconciles missed leads via form polling without duplicates on rerun and updates checkpoint", async () => {
    const mockLead = {
      id: TEST_EXT_LEAD_ID,
      created_time: new Date().toISOString(),
      form_id: TEST_EXT_FORM_ID,
      field_data: [
        { name: "full_name", values: ["Priya Sharma"] },
        { name: "phone_number", values: ["+919876500111"] },
        { name: "email", values: ["priya.rec@test.invalid"] },
      ],
    };

    const first = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async () => ({ items: [mockLead], truncated: false, pagesFetched: 1 }),
    });

    assert.equal(first.formBackfill.formsChecked, 1);
    assert.equal(first.formBackfill.leadsNewlyStaged, 1);
    assert.equal(first.postBackfillProcessing.processed, 1);

    const second = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async () => ({ items: [mockLead], truncated: false, pagesFetched: 1 }),
    });

    assert.equal(second.formBackfill.leadsNewlyStaged, 0);

    const [formRow] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);

    assert.ok(formRow?.metadata?.includes("lastReconciledAt"));
  });

  it("backfills missing formId on ad_incoming_leads idempotently", async () => {
    await db.insert(adIncomingLeads).values({
      id: crypto.randomUUID(),
      platform: "meta",
      connectionId: TEST_CONN_ID,
      accountId: TEST_PAGE_ID,
      campaignId: null,
      formId: null,
      externalLeadId: TEST_BACKFILL_LEAD_ID,
      rawPayload: JSON.stringify({ id: TEST_BACKFILL_LEAD_ID, form_id: TEST_EXT_FORM_ID }),
      status: "processed",
    });

    const result = await backfillMissingIncomingLeadLinks(TEST_CONN_ID);
    assert.ok(result.updated >= 1);

    const [reloaded] = await db
      .select({ formId: adIncomingLeads.formId })
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.externalLeadId, TEST_BACKFILL_LEAD_ID))
      .limit(1);

    assert.equal(reloaded?.formId, TEST_FORM_ID);
  });

  it("requeues failed jobs manually and exposes health snapshot without leaking tokens", async () => {
    await db.insert(adSyncJobs).values({
      id: TEST_FAILED_JOB_ID,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      status: "failed",
      retryCount: 3,
      errorMessage: "Transient Graph timeout",
      metadata: JSON.stringify({ lastErrorCode: "META_GRAPH_API_TRANSIENT_ERROR" }),
    });

    const healthBefore = await getMetaConnectionHealth({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.ok(healthBefore.jobs.recentFailedJobs.some((j) => j.id === TEST_FAILED_JOB_ID));
    const serialized = JSON.stringify(healthBefore);
    assert.equal(serialized.includes("user_token_test"), false);
    assert.equal(serialized.includes("page_token_test"), false);

    const retried = await retryMetaSyncJobs(TEST_ADMIN_ID, {
      mode: "single",
      jobId: TEST_FAILED_JOB_ID,
      limit: 25,
      runImmediately: false,
    });

    assert.equal(retried.requeuedCount, 1);

    const [jobAfter] = await db
      .select({ status: adSyncJobs.status, retryCount: adSyncJobs.retryCount })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, TEST_FAILED_JOB_ID))
      .limit(1);

    assert.equal(jobAfter?.status, "pending");
    assert.equal(jobAfter?.retryCount, 0);

    const logs = await db
      .select({ id: adSyncLogs.id })
      .from(adSyncLogs)
      .where(eq(adSyncLogs.syncJobId, TEST_FAILED_JOB_ID));
    assert.ok(logs.length >= 1);
  });

  it("marks connection permission_required when META_PERMISSION_REVOKED occurs during reconciliation", async () => {
    await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async () => {
        throw new MetaGraphError("Revoked", 403, "META_PERMISSION_REVOKED", {
          metaCode: 10,
          isPermissionRevoked: true,
        });
      },
    });

    const health = await getMetaConnectionHealth({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(health.connection?.status, "error");
    assert.equal(health.connection?.healthState, "permission_required");
    assert.equal(health.connection?.requiresReauthorization, true);
  });
});
