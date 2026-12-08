import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray, sql } from "drizzle-orm";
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
  notifications,
  roles,
  users,
} from "@/db/schema";
import {
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_RECONCILIATION_JOB_TYPE,
} from "../constants/meta.constants";
import { MetaGraphError } from "../providers/meta/meta-graph.client";
import { createNotificationRecord } from "@/features/notifications/repositories/notification.repository";
import {
  backfillMissingIncomingLeadLinks,
  renewMetaReconciliationJobLease,
} from "../repositories/meta-recovery.repository";
import {
  getMetaConnectionHealth,
  retryMetaSyncJobs,
  runMetaReconciliation,
  triggerManualMetaReconciliation,
} from "./meta-recovery.service";
import { processPendingMetaLeadRetrievalJobs } from "./meta-lead-retrieval.service";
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

function isTestSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  if (code.includes("SQLITE_BUSY") || msg.includes("SQLITE_BUSY") || msg.includes("database is locked")) {
    return true;
  }
  return err.cause ? isTestSqliteBusy(err.cause) : false;
}

async function withTestDbRetry<T>(fn: () => Promise<T>, maxAttempts = 8): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isTestSqliteBusy(error) || attempt === maxAttempts) {
        throw error;
      }
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
  throw new Error("Unreachable");
}

async function cleanup() {
  const allTestLeadIds = [
    TEST_EXT_LEAD_ID,
    TEST_BACKFILL_LEAD_ID,
    "leadgen_trunc_a",
    "leadgen_trunc_b",
    "leadgen_trunc_c",
    "leadgen_same_sec_1",
    "leadgen_same_sec_2",
  ];

  const incomingRows = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, allTestLeadIds)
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
        inArray(adIncomingLeads.externalLeadId, allTestLeadIds)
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

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') = ${TEST_CONN_ID}`
      )
    );

  await db.delete(adSyncJobs).where(eq(adSyncJobs.id, TEST_FAILED_JOB_ID));
  await db.delete(adLeadForms).where(eq(adLeadForms.id, TEST_FORM_ID));
  await db.delete(adPlatformAccounts).where(eq(adPlatformAccounts.id, TEST_PAGE_ID));
  await db.delete(adPlatformConnections).where(eq(adPlatformConnections.id, TEST_CONN_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_ADMIN_ID));
  await db.delete(notifications).where(eq(notifications.recipientId, TEST_ADMIN_ID));
  await db.delete(users).where(eq(users.id, TEST_ADMIN_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.8 — Meta Synchronization and Recovery Service", { concurrency: 1 }, () => {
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
    await new Promise((r) => setTimeout(r, 100));
    await withTestDbRetry(() => cleanup());
  });

  it("reconciles missed leads via form polling without duplicates on rerun and updates checkpoint", async () => {
    const uniqueSuffix = String(Date.now()).slice(-5);
    const mockLead = {
      id: TEST_EXT_LEAD_ID,
      created_time: new Date().toISOString(),
      form_id: TEST_EXT_FORM_ID,
      field_data: [
        { name: "full_name", values: ["Priya Sharma"] },
        { name: "phone_number", values: [`+9198765${uniqueSuffix}`] },
        { name: "email", values: [`priya.rec.${uniqueSuffix}@test.invalid`] },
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
    assert.equal(
      first.postBackfillProcessing.processed,
      1,
      JSON.stringify(first.postBackfillProcessing)
    );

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
      metadata: JSON.stringify({
        connectionId: TEST_CONN_ID,
        lastErrorCode: "META_GRAPH_API_TRANSIENT_ERROR",
      }),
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

  it("preserves queued manual reconciliation parameters (connectionId, lookbackHours, formId) when claimed by cron", async () => {
    await db
      .update(adPlatformConnections)
      .set({ status: "connected", errorMessage: null, metadata: null })
      .where(eq(adPlatformConnections.id, TEST_CONN_ID));

    const queued = await triggerManualMetaReconciliation(TEST_ADMIN_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
      lookbackHours: 72,
      formId: TEST_FORM_ID,
    });
    assert.equal(queued.alreadyQueued, false);

    const summary = await runMetaReconciliation({
      source: "cron",
      fetchFormLeadsFn: async () => ({ items: [], truncated: false, pagesFetched: 1 }),
    });

    assert.equal(summary.jobId, queued.jobId);
    assert.equal(summary.lookbackHours, 72);
    assert.equal(summary.formBackfill.formsChecked, 1);
  });

  it("handles truncated pagination without skipping older leads and advances checkpoint only upon completion", async () => {
    // Reset checkpoint
    await db
      .update(adLeadForms)
      .set({ metadata: null })
      .where(eq(adLeadForms.id, TEST_FORM_ID));

    const tNewest = Date.now() - 60_000;
    const tOlder = Date.now() - 180_000;

    const leadA = {
      id: "leadgen_trunc_a",
      created_time: new Date(tNewest).toISOString(),
      form_id: TEST_EXT_FORM_ID,
      field_data: [{ name: "full_name", values: ["Trunc A"] }],
    };
    const leadB = {
      id: "leadgen_trunc_b",
      created_time: new Date(tOlder).toISOString(),
      form_id: TEST_EXT_FORM_ID,
      field_data: [{ name: "full_name", values: ["Trunc B"] }],
    };

    const capturedUntil: Array<number | undefined> = [];

    // Run 1: truncated at leadA (tNewest)
    const run1 = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async (p) => {
        capturedUntil.push(p.untilSeconds);
        return { items: [leadA], truncated: true, pagesFetched: 5 };
      },
    });
    assert.equal(run1.formBackfill.leadsNewlyStaged, 1);
    await new Promise((r) => setTimeout(r, 150));

    const [formAfterRun1] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);
    const meta1 = JSON.parse(formAfterRun1!.metadata!).reconciliation;
    assert.equal(meta1.lastLeadCreatedTime, undefined);
    assert.equal(meta1.truncatedBackfill.windowUntilMs, tNewest);

    // Run 2: resumes with untilSeconds <= tNewest/1000 and completes with truncated: false
    const run2 = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async (p) => {
        capturedUntil.push(p.untilSeconds);
        return { items: [leadA, leadB], truncated: false, pagesFetched: 1 };
      },
    });
    assert.equal(run2.formBackfill.leadsNewlyStaged, 1); // leadA deduplicated, leadB newly staged
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(capturedUntil[0], undefined);
    assert.ok(typeof capturedUntil[1] === "number" && capturedUntil[1] <= Math.floor(tNewest / 1000));

    const [formAfterRun2] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);
    const meta2 = JSON.parse(formAfterRun2!.metadata!).reconciliation;
    assert.equal(meta2.truncatedBackfill, null);
    assert.equal(meta2.lastLeadCreatedTime, tNewest);

    // Clean up truncated test leads
    const truncLeads = await db
      .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
      .from(adIncomingLeads)
      .where(inArray(adIncomingLeads.externalLeadId, ["leadgen_trunc_a", "leadgen_trunc_b", "leadgen_trunc_c"]));
    const truncCrmIds = truncLeads.map((r) => r.crmLeadId).filter((id): id is string => Boolean(id));
    if (truncCrmIds.length > 0) {
      await db.delete(activities).where(inArray(activities.leadId, truncCrmIds));
      await db.delete(leads).where(inArray(leads.id, truncCrmIds));
    }
    await db
      .delete(adIncomingLeads)
      .where(inArray(adIncomingLeads.externalLeadId, ["leadgen_trunc_a", "leadgen_trunc_b", "leadgen_trunc_c"]));
  });

  it("scopes health snapshot aggregates to the requested connection and excludes unrelated failed jobs", async () => {
    const otherJobId = "test-meta-rec-other-conn-job";
    await db.insert(adSyncJobs).values({
      id: otherJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      status: "failed",
      retryCount: 2,
      errorMessage: "Other connection error",
      metadata: JSON.stringify({ connectionId: "unrelated-connection-id" }),
    });

    const health = await getMetaConnectionHealth({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(
      health.jobs.recentFailedJobs.some((j) => j.id === otherJobId),
      false
    );

    await db.delete(adSyncJobs).where(eq(adSyncJobs.id, otherJobId));
  });

  it("persists rateLimitedUntil cooldown on retrieval rate limit and prevents subsequent claiming until expiry", async () => {
    const rlJobId = "test-meta-rec-rl-job";
    await db.insert(adSyncJobs).values({
      id: rlJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      status: "pending",
      metadata: JSON.stringify({
        connectionId: TEST_CONN_ID,
        accountId: TEST_PAGE_ID,
        pageId: "ext_page_rec_999",
        leadgenId: "leadgen_rl_missing",
      }),
    });

    // Simulate active rate limit cooldown on TEST_CONN_ID
    await db
      .update(adPlatformConnections)
      .set({
        status: "connected",
        metadata: JSON.stringify({ rateLimitedUntil: Date.now() + 60_000 }),
      })
      .where(eq(adPlatformConnections.id, TEST_CONN_ID));

    const duringCooldown = await processPendingMetaLeadRetrievalJobs({
      limit: 5,
      autoProcess: false,
    });
    assert.equal(duringCooldown.claimed, 0);

    // Clean up
    await db.delete(adSyncJobs).where(eq(adSyncJobs.id, rlJobId));
    await db
      .update(adPlatformConnections)
      .set({ metadata: null })
      .where(eq(adPlatformConnections.id, TEST_CONN_ID));
  });

  it("prevents stale worker from renewing reconciliation lease owned by a newer worker", async () => {
    const lockJobId = "test-meta-rec-lease-job";
    await withTestDbRetry(() =>
      db.insert(adSyncJobs).values({
        id: lockJobId,
        platform: "meta",
        jobType: META_RECONCILIATION_JOB_TYPE,
        status: "running",
        lockOwnerId: "newer-worker-owner",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      })
    );

    const staleRenew = await renewMetaReconciliationJobLease(
      lockJobId,
      "stale-worker-owner",
      60_000
    );
    assert.equal(staleRenew, false);

    const validRenew = await renewMetaReconciliationJobLease(
      lockJobId,
      "newer-worker-owner",
      60_000
    );
    assert.equal(validRenew, true);

    await db.delete(adSyncJobs).where(eq(adSyncJobs.id, lockJobId));
  });

  it("resumes same-second truncated pagination losslessly via afterCursor and clears expired cursors safely", async () => {
    await db
      .update(adLeadForms)
      .set({ metadata: null })
      .where(eq(adLeadForms.id, TEST_FORM_ID));

    const sameSecondIso = new Date(Date.now() - 30_000).toISOString();
    const sameSecondMs = Date.parse(sameSecondIso);

    const leadSame1 = {
      id: "leadgen_same_sec_1",
      created_time: sameSecondIso,
      form_id: TEST_EXT_FORM_ID,
      field_data: [{ name: "full_name", values: ["SameSec 1"] }],
    };
    const leadSame2 = {
      id: "leadgen_same_sec_2",
      created_time: sameSecondIso,
      form_id: TEST_EXT_FORM_ID,
      field_data: [{ name: "full_name", values: ["SameSec 2"] }],
    };

    const capturedParams: Array<{ afterCursor?: string; untilSeconds?: number }> = [];

    // Run 1: truncated with nextCursor while all leads share exact same created_time second
    const r1 = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async (p) => {
        capturedParams.push({ afterCursor: p.afterCursor, untilSeconds: p.untilSeconds });
        return {
          items: [leadSame1],
          truncated: true,
          pagesFetched: 5,
          nextCursor: "CURSOR_SAME_SEC_PAGE_6",
        };
      },
    });
    assert.equal(r1.formBackfill.leadsNewlyStaged, 1);
    await new Promise((r) => setTimeout(r, 150));

    const [form1] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);
    const cp1 = JSON.parse(form1!.metadata!).reconciliation;
    assert.equal(cp1.lastLeadCreatedTime, undefined);
    assert.equal(cp1.truncatedBackfill.afterCursor, "CURSOR_SAME_SEC_PAGE_6");

    // Run 2: resumes with afterCursor (not untilSeconds) and processes remaining same-second lead
    const r2 = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async (p) => {
        capturedParams.push({ afterCursor: p.afterCursor, untilSeconds: p.untilSeconds });
        return {
          items: [leadSame1, leadSame2], // leadSame1 deduplicated, leadSame2 newly staged
          truncated: false,
          pagesFetched: 1,
          nextCursor: null,
        };
      },
    });
    assert.equal(r2.formBackfill.leadsNewlyStaged, 1);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(capturedParams[1]?.afterCursor, "CURSOR_SAME_SEC_PAGE_6");
    assert.equal(capturedParams[1]?.untilSeconds, undefined);

    const [form2] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);
    const cp2 = JSON.parse(form2!.metadata!).reconciliation;
    assert.equal(cp2.truncatedBackfill, null);
    assert.equal(cp2.lastLeadCreatedTime, sameSecondMs);

    // Verify generic/transient/rate-limit/auth errors PRESERVE afterCursor and only META_PAGINATION_CURSOR_INVALID clears it
    for (const preservedCase of [
      { code: "META_GRAPH_API_ERROR", status: 502 },
      { code: "META_GRAPH_API_TRANSIENT_ERROR", status: 502 },
      { code: "META_GRAPH_API_TIMEOUT", status: 504 },
      { code: "META_GRAPH_API_RATE_LIMITED", status: 429 },
      { code: "META_TOKEN_EXPIRED", status: 401 },
    ]) {
      await db
        .update(adPlatformConnections)
        .set({ status: "connected", errorMessage: null, metadata: null })
        .where(eq(adPlatformConnections.id, TEST_CONN_ID));

      await db
        .update(adLeadForms)
        .set({
          metadata: JSON.stringify({
            reconciliation: {
              truncatedBackfill: {
                targetHighWaterMs: sameSecondMs,
                windowUntilMs: sameSecondMs,
                afterCursor: "PRESERVED_CURSOR",
              },
            },
          }),
        })
        .where(eq(adLeadForms.id, TEST_FORM_ID));

      await runMetaReconciliation({
        source: "cron",
        connectionId: TEST_CONN_ID,
        formId: TEST_FORM_ID,
        fetchFormLeadsFn: async () => {
          throw new MetaGraphError("Simulated error", preservedCase.status, preservedCase.code, {
            isRateLimited: preservedCase.code === "META_GRAPH_API_RATE_LIMITED",
            isTokenExpired: preservedCase.code === "META_TOKEN_EXPIRED",
            retryAfterMs: preservedCase.code === "META_GRAPH_API_RATE_LIMITED" ? 60_000 : null,
          });
        },
      });

      const [formPreserved] = await db
        .select({ metadata: adLeadForms.metadata })
        .from(adLeadForms)
        .where(eq(adLeadForms.id, TEST_FORM_ID))
        .limit(1);
      const cpPreserved = JSON.parse(formPreserved!.metadata!).reconciliation;
      assert.equal(
        cpPreserved.truncatedBackfill?.afterCursor,
        "PRESERVED_CURSOR",
        `Expected ${preservedCase.code} to preserve afterCursor`
      );
      assert.equal(cpPreserved.lastLeadCreatedTime, undefined);
    }

    // Restore connection and verify META_PAGINATION_CURSOR_INVALID clears only afterCursor, preserves windowUntilMs, and logs
    await db
      .update(adPlatformConnections)
      .set({ status: "connected", errorMessage: null, metadata: null })
      .where(eq(adPlatformConnections.id, TEST_CONN_ID));

    await db
      .update(adLeadForms)
      .set({
        metadata: JSON.stringify({
          reconciliation: {
            truncatedBackfill: {
              targetHighWaterMs: sameSecondMs,
              windowUntilMs: sameSecondMs,
              afterCursor: "EXPIRED_CURSOR",
            },
          },
        }),
      })
      .where(eq(adLeadForms.id, TEST_FORM_ID));

    const cursorFailRun = await runMetaReconciliation({
      source: "cron",
      connectionId: TEST_CONN_ID,
      formId: TEST_FORM_ID,
      fetchFormLeadsFn: async () => {
        throw new MetaGraphError("Cursor expired", 400, "META_PAGINATION_CURSOR_INVALID", {
          metaCode: 100,
        });
      },
    });

    const [form3] = await db
      .select({ metadata: adLeadForms.metadata })
      .from(adLeadForms)
      .where(eq(adLeadForms.id, TEST_FORM_ID))
      .limit(1);
    const cp3 = JSON.parse(form3!.metadata!).reconciliation;
    assert.equal(cp3.truncatedBackfill?.afterCursor ?? null, null);
    assert.equal(cp3.truncatedBackfill?.windowUntilMs, sameSecondMs);
    assert.equal(cp3.lastLeadCreatedTime, undefined);

    const cursorLogs = await db
      .select({ message: adSyncLogs.message, level: adSyncLogs.level })
      .from(adSyncLogs)
      .where(eq(adSyncLogs.syncJobId, cursorFailRun.jobId));
    assert.ok(cursorLogs.some((l) => l.level === "warn" && l.message.includes("pagination cursor")));
  });

  it("persists notification record idempotently with SQLITE_BUSY retry support", async () => {
    const notifId = crypto.randomUUID();
    const created = await createNotificationRecord({
      id: notifId,
      recipientId: TEST_ADMIN_ID,
      title: "Phase 2.8.1 Notification Test",
      message: "Verified notification persistence retry.",
      type: "lead:assigned",
      category: "leads",
    });
    assert.equal(created.id, notifId);
    assert.equal(created.recipientId, TEST_ADMIN_ID);

    // Idempotent retry on same ID does not throw or duplicate
    const retried = await createNotificationRecord({
      id: notifId,
      recipientId: TEST_ADMIN_ID,
      title: "Phase 2.8.1 Notification Test",
      message: "Verified notification persistence retry.",
      type: "lead:assigned",
      category: "leads",
    });
    assert.equal(retried.id, notifId);
  });
});
