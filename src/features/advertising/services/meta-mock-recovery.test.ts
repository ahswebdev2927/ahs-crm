import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adIncomingLeads,
  adLeadForms,
  adSyncJobs,
  roles,
  users,
} from "@/db/schema";
import { META_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/meta.constants";
import {
  finalizeMetaSyncJob,
  renewMetaSyncJobLease,
} from "../repositories/meta-sync.repository";
import { fetchMetaLeadsForForm } from "../providers/meta/meta-lead.client";
import { processPendingMetaLeadRetrievalJobs } from "./meta-lead-retrieval.service";
import {
  getMetaConnectionHealth,
  retryMetaSyncJobs,
  runMetaReconciliation,
} from "./meta-recovery.service";
import {
  getMetaMockServerCredentials,
  resetMetaMockRuntimeState,
  setMetaMockScenario,
} from "./__mocks__/meta-mock-config";
import {
  resetMockMetaEnvironment,
  seedMockMetaEnvironment,
} from "./__mocks__/meta-mock-control.service";
import { dispatchMockWebhookToHandler } from "./__mocks__/meta-webhook.simulator";

const TEST_ROLE_ID = 999011;
const TEST_ADMIN_ID = "test-meta-210-rec-admin";

let originalMockEnv: string | undefined;
let originalAppId: string | undefined;
let originalAppSecret: string | undefined;
let originalVerifyToken: string | undefined;
let originalEncKey: string | undefined;

async function cleanupRecovery() {
  await resetMockMetaEnvironment();
  await db.delete(users).where(eq(users.id, TEST_ADMIN_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.10 — Meta Mock Failure, Recovery & Resilience", { concurrency: 1 }, () => {
  before(async () => {
    originalMockEnv = process.env.ADS_MOCK_MODE;
    originalAppId = process.env.META_APP_ID;
    originalAppSecret = process.env.META_APP_SECRET;
    originalVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    originalEncKey = process.env.ENCRYPTION_KEY;

    process.env.ADS_MOCK_MODE = "true";
    const creds = getMetaMockServerCredentials();
    process.env.META_APP_ID = creds.appId;
    process.env.META_APP_SECRET = creds.appSecret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = creds.verifyToken;
    process.env.ENCRYPTION_KEY =
      process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.length >= 32
        ? process.env.ENCRYPTION_KEY
        : "0123456789abcdef0123456789abcdef";

    resetMetaMockRuntimeState();
    await cleanupRecovery();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Meta 2.10 Recovery Role",
      code: "test_meta_210_rec_role",
    });

    await db.insert(users).values({
      id: TEST_ADMIN_ID,
      name: "Test Recovery Admin",
      email: "mock.rec.210@ahs-test.invalid",
      passwordHash: "hash",
      roleId: TEST_ROLE_ID,
      status: "active",
    });
  });

  after(async () => {
    await new Promise((r) => setTimeout(r, 1500));
    await cleanupRecovery();
    process.env.ADS_MOCK_MODE = originalMockEnv;
    process.env.META_APP_ID = originalAppId;
    process.env.META_APP_SECRET = originalAppSecret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = originalVerifyToken;
    process.env.ENCRYPTION_KEY = originalEncKey;
    resetMetaMockRuntimeState();
  });

  it("recovers after transient 503 failures and handles network timeouts", async () => {
    setMetaMockScenario("healthy");
    await seedMockMetaEnvironment(TEST_ADMIN_ID);

    // Trigger a webhook for lead 1 while Graph API is in transient_server_error (fails 2 times, then succeeds)
    const wh = await dispatchMockWebhookToHandler({
      leadgenId: "leadgen_mock_01_complete",
    });
    assert.equal(wh.status, 200);

    // 1st attempt: network_timeout -> job is scheduled for retry
    setMetaMockScenario("network_timeout");
    const timeoutRun = await processPendingMetaLeadRetrievalJobs({
      limit: 5,
      autoProcess: false,
    });
    assert.equal(timeoutRun.retried, 1);

    // 2nd attempt: transient_server_error with 1 failure (allowRetry: true retries inside client, succeeds on 2nd internal attempt)
    setMetaMockScenario("transient_server_error", { transientFailures: 1 });
    await dispatchMockWebhookToHandler({ leadgenId: "leadgen_mock_03_missing_optional" });

    const recoveredRun = await processPendingMetaLeadRetrievalJobs({
      limit: 5,
      autoProcess: false,
    });
    assert.equal(recoveredRun.succeeded, 1);
  });

  it("handles rate-limit cooldown, token expiry, and permission revocation states", async () => {
    setMetaMockScenario("healthy");
    await seedMockMetaEnvironment(TEST_ADMIN_ID);

    // Rate limited -> scheduled for retry
    await dispatchMockWebhookToHandler({ leadgenId: "leadgen_mock_02_first_last" });
    setMetaMockScenario("rate_limited");
    const rlRun = await processPendingMetaLeadRetrievalJobs({
      limit: 5,
      autoProcess: false,
    });
    assert.equal(rlRun.retried, 1);

    const healthRl = await getMetaConnectionHealth({ ownershipType: "ahs" });
    assert.equal(healthRl.connection?.healthState, "rate_limited");

    // Reset mock connection state before testing token expiry & permission revocation
    setMetaMockScenario("healthy");
    await seedMockMetaEnvironment(TEST_ADMIN_ID);

    // Token expired -> healthState becomes "expired"
    setMetaMockScenario("token_expired");
    await dispatchMockWebhookToHandler({ leadgenId: "leadgen_mock_04_missing_email" });
    await processPendingMetaLeadRetrievalJobs({ limit: 5, autoProcess: false });

    const healthExpired = await getMetaConnectionHealth({ ownershipType: "ahs" });
    assert.equal(healthExpired.connection?.healthState, "expired");

    // Reset mock connection state before testing permission revocation
    setMetaMockScenario("healthy");
    await seedMockMetaEnvironment(TEST_ADMIN_ID);

    // Permission revoked -> healthState becomes "permission_required"
    setMetaMockScenario("permission_revoked");
    await dispatchMockWebhookToHandler({ leadgenId: "leadgen_mock_05_missing_phone" });
    await processPendingMetaLeadRetrievalJobs({ limit: 5, autoProcess: false });

    const healthRevoked = await getMetaConnectionHealth({ ownershipType: "ahs" });
    assert.equal(healthRevoked.connection?.healthState, "permission_required");

    // Manual bulk retry once healthy
    setMetaMockScenario("healthy");
    const retryRes = await retryMetaSyncJobs(TEST_ADMIN_ID, {
      mode: "bulk",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      limit: 20,
      runImmediately: false,
    });
    assert.ok(retryRes.requeuedCount >= 1);
  });

  it("enforces worker fencing, lease expiry, pagination recovery, reconciliation, and DB idempotency", async () => {
    setMetaMockScenario("healthy");
    const seeded = await seedMockMetaEnvironment(TEST_ADMIN_ID);

    // 1. Worker fencing check: create a job owned by worker-B, then attempt stale worker-A lease renewal/completion
    const fencedJobId = crypto.randomUUID();
    await db.insert(adSyncJobs).values({
      id: fencedJobId,
      platform: "meta",
      jobType: "meta_metadata_sync",
      status: "running",
      idempotencyKey: `fence_test_${fencedJobId}`,
      lockOwnerId: "worker-B",
      leaseExpiresAt: new Date(Date.now() + 60_000),
      startedAt: new Date(),
      retryCount: 1,
    });

    const staleRenew = await renewMetaSyncJobLease(
      fencedJobId,
      "worker-A-stale",
      120_000
    );
    assert.equal(staleRenew, false, "Stale worker lease must be fenced out");

    const staleComplete = await finalizeMetaSyncJob({
      jobId: fencedJobId,
      lockOwnerId: "worker-A-stale",
      status: "completed",
      metadata: { ok: true },
    });
    assert.equal(staleComplete, false, "Stale worker cannot complete another worker's job");

    await db.delete(adSyncJobs).where(eq(adSyncJobs.id, fencedJobId));

    // 2. Pagination & invalid cursor recovery
    const creds = getMetaMockServerCredentials();
    const paginated = await fetchMetaLeadsForForm({
      formId: "form_ahs_mock_01",
      pageAccessToken: creds.pageAccessTokens.page_ahs_mock_01,
      appSecret: creds.appSecret,
      graphApiVersion: creds.graphApiVersion,
      limit: 3,
      maxPages: 5,
    });
    assert.ok(paginated.items.length >= 6);
    assert.equal(paginated.truncated, false);

    setMetaMockScenario("invalid_cursor");
    await assert.rejects(
      () =>
        fetchMetaLeadsForForm({
          formId: "form_ahs_mock_01",
          pageAccessToken: creds.pageAccessTokens.page_ahs_mock_01,
          appSecret: creds.appSecret,
          graphApiVersion: creds.graphApiVersion,
          limit: 2,
          maxPages: 5,
        }),
      (err: unknown) => err instanceof Error
    );

    // 3. Scheduled reconciliation recovers missed leads & maintains DB-level idempotency
    setMetaMockScenario("healthy");
    const [form3] = await db
      .select({ id: adLeadForms.id })
      .from(adLeadForms)
      .where(eq(adLeadForms.externalFormId, "form_ahs_mock_03"));
    assert.ok(form3);

    // Compute lookback relative to the 2026-12-09 fixture timestamps so the test remains deterministic over time
    const fixtureLookbackHours = Math.max(
      72,
      Math.ceil((Date.now() - Date.parse("2026-12-09T00:00:00Z")) / 3600_000) + 24
    );

    const rec1 = await runMetaReconciliation({
      connectionId: seeded.connectionId,
      formId: form3.id,
      lookbackHours: fixtureLookbackHours,
      source: "manual",
    });
    assert.ok(rec1.formBackfill.leadsFetched >= 1);

    await new Promise((r) => setTimeout(r, 300));

    // Run reconciliation a second time: DB unique constraints & idempotency must prevent duplicate incoming leads
    const rec2 = await runMetaReconciliation({
      connectionId: seeded.connectionId,
      formId: form3.id,
      lookbackHours: fixtureLookbackHours,
      source: "manual",
    });
    assert.equal(rec2.formBackfill.leadsFetched, rec1.formBackfill.leadsFetched);
    assert.equal(rec2.formBackfill.leadsNewlyStaged, 0);

    const [countRow] = await db
      .select({ count: sql<number>`count(*)` })
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "meta"),
          inArray(adIncomingLeads.externalLeadId, [
            "leadgen_mock_16_page_2_form_3",
          ])
        )
      );
    assert.equal(Number(countRow?.count ?? 0), 1);
  });
});
