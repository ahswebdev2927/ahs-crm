import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adAdGroups,
  adAds,
  adCampaigns,
  adIncomingLeads,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
  adWebhookEvents,
  auditLogs,
  customers,
  leads,
  roles,
  users,
} from "@/db/schema";
import { encryptSecret } from "../utils/encryption";
import {
  META_CONFIGURED_SCOPES,
  META_LEAD_PROCESSING_JOB_TYPE,
  META_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/meta.constants";
import { SYNC_JOB_CONFIG } from "../constants";
import { upsertMetaConnection } from "../repositories/meta-connection.repository";
import { fetchMetaLeadsForForm } from "../providers/meta/meta-lead.client";
import { flattenMetaFieldData, normalizeMetaLeadPayload } from "./lead-normalizer.service";
import { processMetaWebhookDelivery } from "./meta-webhook.service";
import {
  getMetaIncomingLeadsPreview,
  processPendingMetaLeadRetrievalJobs,
  retrieveAndStageSingleMetaLead,
} from "./meta-lead-retrieval.service";
import { MockMetaGraphApiAdapter } from "./__mocks__/meta-lead-graph.mock";
import { SYNTHETIC_META_LEADS } from "./__mocks__/meta-lead-fixtures";

const TEST_ROLE_ID = 999006;
const TEST_USER_ID = "test-meta-lead-ret-user-1";
const TEST_CUSTOMER_ID = "test-meta-lead-ret-cust-1";
const TEST_PAGE_ID = "998877665501";
const TEST_APP_SECRET = "test_meta_app_secret_value_123456";
const TEST_PAGE_TOKEN = "page_secret_token_26_xyz";

const ALL_TEST_LEAD_IDS = [
  SYNTHETIC_META_LEADS.complete.id,
  SYNTHETIC_META_LEADS.partialMetadataAndFields.id,
  SYNTHETIC_META_LEADS.minimalUnnamed.id,
  SYNTHETIC_META_LEADS.multiValueAndUnknownFields.id,
  "leadgen_mock_invalid_05",
  "leadgen_mock_rate_06",
  "leadgen_mock_expired_07",
  "leadgen_mock_exhaust_08",
  "leadgen_mock_perm_09",
  "leadgen_mock_lease_10",
  "leadgen_mock_conc_11",
  "leadgen_mock_conc_12",
];

const ORIGINAL_ENV = { ...process.env };

function setValidEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = TEST_APP_SECRET;
  process.env.META_WEBHOOK_VERIFY_TOKEN = "test_meta_verify_token_secret_987";
  process.env.META_GRAPH_API_VERSION = "v27.0";
  process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

function signWebhookPayload(rawBody: Buffer): string {
  const hex = crypto.createHmac("sha256", TEST_APP_SECRET).update(rawBody).digest("hex");
  return `sha256=${hex}`;
}

async function cleanupFixtures() {
  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.customerId, TEST_CUSTOMER_ID));
  const connIds = conns.map((c) => c.id);

  await db
    .delete(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, ALL_TEST_LEAD_IDS)
      )
    );

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        inArray(adSyncJobs.jobType, [
          META_LEAD_RETRIEVAL_JOB_TYPE,
          META_LEAD_PROCESSING_JOB_TYPE,
        ])
      )
    );

  await db.delete(adAds).where(eq(adAds.externalAdId, "ad_ext_2601"));
  await db.delete(adAdGroups).where(eq(adAdGroups.externalAdGroupId, "adset_ext_2601"));
  await db.delete(adCampaigns).where(eq(adCampaigns.externalCampaignId, "camp_ext_2601"));
  await db.delete(adLeadForms).where(eq(adLeadForms.externalFormId, "form_ext_2601"));

  if (connIds.length > 0) {
    await db
      .delete(adWebhookEvents)
      .where(inArray(adWebhookEvents.connectionId, connIds));
    await db
      .delete(adPlatformAccounts)
      .where(inArray(adPlatformAccounts.connectionId, connIds));
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.id, connIds));
  }

  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_USER_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.6 — Comprehensive Mock-Based Meta Lead Retrieval Integration", () => {
  let connectionId = "";
  let pageAccountId = "";
  let localCampaignId = "";
  let localFormId = "";
  let leadsCountBeforeSuite = 0;
  let mockGraph: MockMetaGraphApiAdapter;

  before(async () => {
    setValidEnv();
    await cleanupFixtures();

    const existingLeads = await db.select({ id: leads.id }).from(leads);
    leadsCountBeforeSuite = existingLeads.length;

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test SuperAdmin 26",
      code: "test_super_admin_26",
      description: "Test role for Phase 2.6",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Test SuperAdmin 26",
      email: "test-meta-lead-26@ahs.local",
      passwordHash: "hash",
      roleId: TEST_ROLE_ID,
      status: "active",
    });

    await db.insert(customers).values({
      id: TEST_CUSTOMER_ID,
      name: "Test Client 26",
      company: "Test Client 26",
      phone: "9000000099",
      status: "active",
      ownerId: TEST_USER_ID,
    });

    const conn = await upsertMetaConnection({
      ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER_ID },
      name: "Client Meta Test Connection 26",
      encryptedAccessToken: encryptSecret("user_access_token_26_secret"),
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      metadataJson: JSON.stringify({
        ownershipType: "client",
        grantedScopes: [...META_CONFIGURED_SCOPES],
      }),
      connectedById: TEST_USER_ID,
    });

    connectionId = conn.id;
    pageAccountId = crypto.randomUUID();

    await db.insert(adPlatformAccounts).values({
      id: pageAccountId,
      connectionId,
      platform: "meta",
      assetType: "page",
      externalAccountId: TEST_PAGE_ID,
      name: "AHS Test Page 26",
      status: "connected",
      accessToken: encryptSecret(TEST_PAGE_TOKEN),
      metadata: JSON.stringify({
        category: "Home Improvement",
        tasks: ["MANAGE", "ADVERTISE"],
        accountStatus: null,
        disableReason: null,
        generalReady: true,
        generalReadinessReason: null,
        leadAdsEligible: true,
        leadAdsEligibilityReason: null,
      }),
    });

    localFormId = "local-form-2601";
    await db.insert(adLeadForms).values({
      id: localFormId,
      accountId: pageAccountId,
      platform: "meta",
      externalFormId: "form_ext_2601",
      name: "Solar Rooftop Enquiry Form",
      status: "ACTIVE",
    });

    localCampaignId = "local-camp-2601";
    await db.insert(adCampaigns).values({
      id: localCampaignId,
      platform: "meta",
      externalCampaignId: "camp_ext_2601",
      name: "Summer Solar Campaign",
      status: "ACTIVE",
    });

    await db.insert(adAdGroups).values({
      id: "local-adset-2601",
      campaignId: localCampaignId,
      externalAdGroupId: "adset_ext_2601",
      name: "Pune Homeowners 25-55",
      status: "ACTIVE",
    });

    await db.insert(adAds).values({
      id: "local-ad-2601",
      adGroupId: "local-adset-2601",
      leadFormId: localFormId,
      externalAdId: "ad_ext_2601",
      name: "Hero Solar Video Ad",
      status: "ACTIVE",
    });

    mockGraph = new MockMetaGraphApiAdapter(TEST_APP_SECRET);
    mockGraph.install();
  });

  after(async () => {
    mockGraph.restore();
    process.env = { ...ORIGINAL_ENV };

    const leadsAfterSuite = await db.select({ id: leads.id }).from(leads);
    assert.equal(
      leadsAfterSuite.length,
      leadsCountBeforeSuite,
      "Phase 2.6 must never create rows in CRM leads table"
    );

    await cleanupFixtures();
  });

  it("1. Normalizes synthetic fixtures: complete, partial, minimal unnamed, multi-value, and unknown fields", () => {
    const flatMulti = flattenMetaFieldData([
      ...SYNTHETIC_META_LEADS.multiValueAndUnknownFields.field_data,
    ]);
    assert.equal(flatMulti.property_types, "Residential, Commercial");
    assert.equal(flatMulti.custom_note_question, "Call after 4 PM");

    const partial = normalizeMetaLeadPayload(
      { ...SYNTHETIC_META_LEADS.partialMetadataAndFields },
      { pageId: TEST_PAGE_ID }
    );
    assert.equal(partial.name, "Test Beta");
    assert.equal(partial.phone, null);
    assert.equal(partial.email, null);
    assert.equal(partial.pageId, TEST_PAGE_ID);
    assert.ok(partial.submittedAt);

    const minimal = normalizeMetaLeadPayload({
      ...SYNTHETIC_META_LEADS.minimalUnnamed,
    });
    assert.equal(minimal.name, "Unnamed Lead");
    assert.equal(minimal.phone, null);
    assert.equal(minimal.email, null);

    const multi = normalizeMetaLeadPayload({
      ...SYNTHETIC_META_LEADS.multiValueAndUnknownFields,
    });
    assert.equal(multi.name, "Test Lead Gamma");
    assert.equal(multi.phone, "9000000004");
    assert.equal(
      (multi.customFields?.flattenedFields as Record<string, string>)?.property_types,
      "Residential, Commercial"
    );
  });

  it("2. Executes end-to-end webhook -> ad_sync_jobs -> mock Graph API -> normalization -> local enrichment -> ad_incoming_leads", async () => {
    mockGraph.reset();
    mockGraph.mockPath(`/v27.0/${SYNTHETIC_META_LEADS.complete.id}`, {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.complete,
    });
    mockGraph.mockPath(`/v27.0/${SYNTHETIC_META_LEADS.partialMetadataAndFields.id}`, {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.partialMetadataAndFields,
    });
    mockGraph.mockPath(`/v27.0/${SYNTHETIC_META_LEADS.minimalUnnamed.id}`, {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.minimalUnnamed,
    });
    mockGraph.mockPath(`/v27.0/${SYNTHETIC_META_LEADS.multiValueAndUnknownFields.id}`, {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.multiValueAndUnknownFields,
    });

    // Deliver signed Meta webhook batch (Phase 2.5 -> Phase 2.6 handoff)
    const webhookBody = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: TEST_PAGE_ID,
            time: 1765089000,
            changes: [
              {
                field: "leadgen",
                value: {
                  leadgen_id: SYNTHETIC_META_LEADS.complete.id,
                  page_id: TEST_PAGE_ID,
                  form_id: "form_ext_2601",
                  ad_id: "ad_ext_2601",
                  created_time: 1765089000,
                },
              },
              {
                field: "leadgen",
                value: {
                  leadgen_id: SYNTHETIC_META_LEADS.partialMetadataAndFields.id,
                  page_id: TEST_PAGE_ID,
                  form_id: "form_ext_2601",
                  ad_id: "ad_ext_2601",
                  created_time: 1765090800,
                },
              },
              {
                field: "leadgen",
                value: {
                  leadgen_id: SYNTHETIC_META_LEADS.minimalUnnamed.id,
                  page_id: TEST_PAGE_ID,
                },
              },
              {
                field: "leadgen",
                value: {
                  leadgen_id: SYNTHETIC_META_LEADS.multiValueAndUnknownFields.id,
                  page_id: TEST_PAGE_ID,
                  form_id: "form_ext_2601",
                },
              },
            ],
          },
        ],
      }),
      "utf8"
    );

    const delivery = await processMetaWebhookDelivery(
      webhookBody,
      signWebhookPayload(webhookBody)
    );
    assert.equal(delivery.queued, 4);

    const summary = await processPendingMetaLeadRetrievalJobs({
      limit: 10,
      triggeredByUserId: TEST_USER_ID,
      autoProcess: false,
    });
    assert.equal(summary.claimed, 4);
    assert.equal(summary.succeeded, 4);
    assert.equal(summary.retried, 0);
    assert.equal(summary.failed, 0);

    // Verify all mock Graph API requests carried valid appsecret_proof
    assert.equal(mockGraph.requests.length, 4);
    for (const req of mockGraph.requests) {
      assert.equal(req.hasAccessToken, true);
      assert.equal(req.hasAppSecretProof, true);
      assert.equal(req.appSecretProofValid, true);
    }

    // Verify staged records in ad_incoming_leads
    const stagedRows = await db
      .select()
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "meta"),
          inArray(adIncomingLeads.externalLeadId, [
            SYNTHETIC_META_LEADS.complete.id,
            SYNTHETIC_META_LEADS.partialMetadataAndFields.id,
            SYNTHETIC_META_LEADS.minimalUnnamed.id,
            SYNTHETIC_META_LEADS.multiValueAndUnknownFields.id,
          ])
        )
      );
    assert.equal(stagedRows.length, 4);

    const completeRow = stagedRows.find(
      (r) => r.externalLeadId === SYNTHETIC_META_LEADS.complete.id
    )!;
    assert.equal(completeRow.status, "pending");
    assert.equal(completeRow.campaignId, localCampaignId);
    assert.equal(completeRow.formId, localFormId);
    assert.equal(completeRow.crmLeadId, null);

    const completeNorm = JSON.parse(completeRow.normalizedPayload!);
    assert.equal(completeNorm.name, "Test Lead Alpha");
    assert.equal(completeNorm.phone, "9000000001");
    assert.equal(completeNorm.email, "alpha@test.invalid");

    // Verify unknown provider fields are preserved in rawPayload
    const multiRow = stagedRows.find(
      (r) => r.externalLeadId === SYNTHETIC_META_LEADS.multiValueAndUnknownFields.id
    )!;
    const multiRaw = JSON.parse(multiRow.rawPayload);
    assert.equal(multiRaw.unexpected_provider_flag, "v27_beta");
    assert.equal(multiRaw.lead_quality_score, 92);

    // Verify no PII or tokens in ad_sync_logs
    const jobRows = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE)
        )
      );
    const logs = await db
      .select()
      .from(adSyncLogs)
      .where(inArray(adSyncLogs.syncJobId, jobRows.map((j) => j.id)));
    const serializedLogs = JSON.stringify(logs);
    assert.ok(!serializedLogs.includes("9000000001"));
    assert.ok(!serializedLogs.includes("alpha@test.invalid"));
    assert.ok(!serializedLogs.includes(TEST_PAGE_TOKEN));
    assert.ok(!serializedLogs.includes(TEST_APP_SECRET));
  });

  it("3. Enforces DB-level idempotency on repeated retrieval and duplicate inserts", async () => {
    mockGraph.reset();
    mockGraph.mockPath(`/v27.0/${SYNTHETIC_META_LEADS.complete.id}`, {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.complete,
    });

    const again = await retrieveAndStageSingleMetaLead(
      TEST_USER_ID,
      {
        leadgenId: SYNTHETIC_META_LEADS.complete.id,
        pageExternalId: TEST_PAGE_ID,
      },
      { autoProcess: false }
    );
    assert.equal(again.created, false);

    const rows = await db
      .select({ id: adIncomingLeads.id })
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "meta"),
          eq(adIncomingLeads.externalLeadId, SYNTHETIC_META_LEADS.complete.id)
        )
      );
    assert.equal(rows.length, 1);

    // Direct duplicate insert must be rejected by partial unique index
    await assert.rejects(
      async () =>
        db.insert(adIncomingLeads).values({
          id: crypto.randomUUID(),
          platform: "meta",
          externalLeadId: SYNTHETIC_META_LEADS.complete.id,
          rawPayload: "{}",
          status: "pending",
        }),
      (err: unknown) => {
        const msg =
          err instanceof Error
            ? `${err.message} ${String((err as { cause?: { message?: string } }).cause?.message ?? "")}`
            : String(err);
        return msg.includes("UNIQUE constraint failed");
      }
    );
  });

  it("4. Handles invalid Graph responses, rate limits, token expiry (190), permanent errors, and retry exhaustion", async () => {
    mockGraph.reset();

    // 4a. Invalid schema response (missing id) -> permanent fail
    const invalidJobId = "job-invalid-05";
    await db.insert(adSyncJobs).values({
      id: invalidJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_invalid_05",
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_invalid_05",
      }),
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_invalid_05", {
      kind: "json",
      status: 200,
      body: SYNTHETIC_META_LEADS.invalidSchemaResponse,
    });

    // 4b. Rate limit (429, code 17) -> retrying with backoff
    const rateJobId = "job-rate-06";
    await db.insert(adSyncJobs).values({
      id: rateJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_rate_06",
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_rate_06",
      }),
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_rate_06", {
      kind: "json",
      status: 429,
      body: { error: { message: "User request limit reached", code: 17 } },
    });

    // 4c. Expired token (code 190, 401) -> permanent fail immediately
    const expiredJobId = "job-expired-07";
    await db.insert(adSyncJobs).values({
      id: expiredJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_expired_07",
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_expired_07",
      }),
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_expired_07", {
      kind: "json",
      status: 401,
      body: { error: { message: "Session has expired", code: 190 } },
    });

    // 4d. Retry exhaustion (already at MAX_RETRIES, transient 502) -> failed
    const exhaustWhId = "wh-exhaust-08";
    const exhaustJobId = "job-exhaust-08";
    await db.insert(adWebhookEvents).values({
      id: exhaustWhId,
      platform: "meta",
      connectionId,
      accountId: pageAccountId,
      eventId: "meta:leadgen:leadgen_mock_exhaust_08",
      externalLeadId: "leadgen_mock_exhaust_08",
      payload: "{}",
      status: "queued",
    });
    await db.insert(adSyncJobs).values({
      id: exhaustJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      webhookEventId: exhaustWhId,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_exhaust_08",
      status: "retrying",
      retryCount: SYNC_JOB_CONFIG.MAX_RETRIES,
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_exhaust_08",
        nextRetryAt: Date.now() - 1000,
      }),
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_exhaust_08", {
      kind: "json",
      status: 502,
      body: { error: { message: "Temporary upstream failure", code: 2 } },
    });

    // 4e. Permanent 400 error -> failed immediately
    const permJobId = "job-perm-09";
    await db.insert(adSyncJobs).values({
      id: permJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_perm_09",
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_perm_09",
      }),
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_perm_09", {
      kind: "json",
      status: 400,
      body: { error: { message: "Unsupported get request", code: 100 } },
    });

    // Phase 2.8 halts the affected connection on rate-limit or token-expiry; drain across calls to verify all 5 jobs
    let claimed = 0;
    let retried = 0;
    let failed = 0;
    for (let pass = 0; pass < 5; pass++) {
      const s = await processPendingMetaLeadRetrievalJobs({
        limit: 10,
        autoProcess: false,
      });
      claimed += s.claimed;
      retried += s.retried;
      failed += s.failed;
      if (s.claimed === 0) break;
      // Restore connection if 4c marked it expired so remaining jobs in this test can be drained
      await db
        .update(adPlatformConnections)
        .set({ status: "connected", errorMessage: null, metadata: null })
        .where(eq(adPlatformConnections.id, connectionId));
    }
    assert.equal(claimed, 5);
    assert.equal(retried, 1);
    assert.equal(failed, 4);

    const [rateJob] = await db.select().from(adSyncJobs).where(eq(adSyncJobs.id, rateJobId)).limit(1);
    assert.equal(rateJob.status, "retrying");
    assert.equal(rateJob.retryCount, 1);
    const rateMeta = JSON.parse(rateJob.metadata!);
    assert.ok(rateMeta.nextRetryAt > Date.now() - 1000);

    const [exhaustWh] = await db
      .select()
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.id, exhaustWhId))
      .limit(1);
    assert.equal(exhaustWh.status, "failed");

    // Clean up retrying job and restore connection status so subsequent tests are unaffected
    await db.delete(adSyncJobs).where(eq(adSyncJobs.id, rateJobId));
    await db
      .update(adPlatformConnections)
      .set({ status: "connected", errorMessage: null, metadata: null })
      .where(eq(adPlatformConnections.id, connectionId));
  });

  it("5. Recovers expired worker leases and prevents double-processing across concurrent workers", async () => {
    mockGraph.reset();

    const leaseJobId = "job-lease-10";
    await db.insert(adSyncJobs).values({
      id: leaseJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: "meta:lead_retrieval:leadgen_mock_lease_10",
      status: "running",
      lockOwnerId: "crashed-worker-pid-999",
      startedAt: new Date(Date.now() - 10 * 60_000),
      leaseExpiresAt: new Date(Date.now() - 5 * 60_000),
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: "leadgen_mock_lease_10",
      }),
    });

    await db.insert(adSyncJobs).values([
      {
        id: "job-conc-11",
        platform: "meta",
        jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
        idempotencyKey: "meta:lead_retrieval:leadgen_mock_conc_11",
        status: "pending",
        metadata: JSON.stringify({
          connectionId,
          accountId: pageAccountId,
          pageId: TEST_PAGE_ID,
          leadgenId: "leadgen_mock_conc_11",
        }),
      },
      {
        id: "job-conc-12",
        platform: "meta",
        jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
        idempotencyKey: "meta:lead_retrieval:leadgen_mock_conc_12",
        status: "pending",
        metadata: JSON.stringify({
          connectionId,
          accountId: pageAccountId,
          pageId: TEST_PAGE_ID,
          leadgenId: "leadgen_mock_conc_12",
        }),
      },
    ]);

    mockGraph.mockPath("/v27.0/leadgen_mock_lease_10", {
      kind: "json",
      status: 200,
      body: { id: "leadgen_mock_lease_10", field_data: [{ name: "full_name", values: ["Recovered Lead"] }] },
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_conc_11", {
      kind: "json",
      status: 200,
      body: { id: "leadgen_mock_conc_11", field_data: [{ name: "full_name", values: ["Concurrent Lead 1"] }] },
    });
    mockGraph.mockPath("/v27.0/leadgen_mock_conc_12", {
      kind: "json",
      status: 200,
      body: { id: "leadgen_mock_conc_12", field_data: [{ name: "full_name", values: ["Concurrent Lead 2"] }] },
    });

    // Launch two workers concurrently
    const [w1, w2] = await Promise.all([
      processPendingMetaLeadRetrievalJobs({ limit: 10, autoProcess: false }),
      processPendingMetaLeadRetrievalJobs({ limit: 10, autoProcess: false }),
    ]);

    assert.equal(w1.succeeded + w2.succeeded, 3);
    assert.equal(w1.failed + w2.failed, 0);
    assert.ok(w1.lockedOut || w2.lockedOut || w1.claimed + w2.claimed === 3);
  });

  it("6. Supports paginated form leads retrieval and omits rawPayload from incoming preview DTO", async () => {
    mockGraph.reset();
    mockGraph.mockPath(
      "/v27.0/form_ext_2601/leads",
      {
        kind: "json",
        status: 200,
        body: {
          data: [SYNTHETIC_META_LEADS.complete],
          paging: {
            cursors: { after: "cursor_page_2" },
            next: "https://graph.facebook.com/v27.0/form_ext_2601/leads?after=cursor_page_2",
          },
        },
      },
      {
        kind: "json",
        status: 200,
        body: {
          data: [SYNTHETIC_META_LEADS.partialMetadataAndFields],
        },
      }
    );

    const formLeads = await fetchMetaLeadsForForm({
      formId: "form_ext_2601",
      pageAccessToken: TEST_PAGE_TOKEN,
      appSecret: TEST_APP_SECRET,
      graphApiVersion: "v27.0",
    });
    assert.equal(formLeads.items.length, 2);
    assert.equal(formLeads.pagesFetched, 2);

    const preview = await getMetaIncomingLeadsPreview({ page: 1, limit: 20 });
    assert.ok(preview.items.length >= 4);
    for (const item of preview.items) {
      assert.equal("rawPayload" in item, false, "Preview DTO must never expose rawPayload");
    }
  });
});
