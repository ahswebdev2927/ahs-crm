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
  META_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/meta.constants";
import { upsertMetaConnection } from "../repositories/meta-connection.repository";
import { flattenMetaFieldData, normalizeMetaLeadPayload } from "./lead-normalizer.service";
import {
  getMetaIncomingLeadsPreview,
  processPendingMetaLeadRetrievalJobs,
  retrieveAndStageSingleMetaLead,
} from "./meta-lead-retrieval.service";

const TEST_ROLE_ID = 999006;
const TEST_USER_ID = "test-meta-lead-ret-user-1";
const TEST_CUSTOMER_ID = "test-meta-lead-ret-cust-1";
const TEST_PAGE_ID = "998877665501";
const TEST_LEAD_1 = "leadgen_2601";
const TEST_LEAD_2 = "leadgen_2602";
const TEST_LEAD_3 = "leadgen_2603";
const TEST_LEAD_4 = "leadgen_2604";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = "test_meta_app_secret_value_123456";
  process.env.META_WEBHOOK_VERIFY_TOKEN = "test_meta_verify_token_secret_987";
  process.env.META_GRAPH_API_VERSION = "v27.0";
  process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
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
        inArray(adIncomingLeads.externalLeadId, [TEST_LEAD_1, TEST_LEAD_2, TEST_LEAD_3, TEST_LEAD_4])
      )
    );

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE)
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

describe("Phase 2.6 — Meta Lead Retrieval", () => {
  let connectionId = "";
  let pageAccountId = "";
  let localCampaignId = "";
  let localFormId = "";

  before(async () => {
    setValidEnv();
    await cleanupFixtures();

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
      phone: "9876543219",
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
      accessToken: encryptSecret("page_secret_token_26_xyz"),
      metadata: JSON.stringify({
        tasks: ["MANAGE", "ADVERTISE"],
        generalReady: true,
        leadAdsEligible: true,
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
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
    await cleanupFixtures();
  });

  it("normalizes Meta field_data with custom answers and partial metadata", () => {
    const flat = flattenMetaFieldData([
      { name: "full_name", values: ["Rohan Kulkarni"] },
      { name: "phone_number", values: ["+91 98765 43210"] },
      { name: "email", values: ["Rohan@Example.COM"] },
      { name: "city", values: ["Pune"] },
      { name: "roof_area_sqft", values: ["1200 sq ft"] },
    ]);
    assert.equal(flat.full_name, "Rohan Kulkarni");
    assert.equal(flat.roof_area_sqft, "1200 sq ft");

    const normalized = normalizeMetaLeadPayload(
      {
        id: TEST_LEAD_1,
        created_time: "2026-12-07T06:00:00+0000",
        field_data: [
          { name: "first_name", values: ["Asha"] },
          { name: "last_name", values: ["Deshmukh"] },
          { name: "roof_area_sqft", values: ["1500"] },
        ],
      },
      { pageId: TEST_PAGE_ID }
    );

    assert.equal(normalized.name, "Asha Deshmukh");
    assert.equal(normalized.phone, null);
    assert.equal(normalized.email, null);
    assert.equal(normalized.platform, "meta");
    assert.equal(normalized.pageId, TEST_PAGE_ID);
    assert.ok(normalized.submittedAt);
    assert.ok(normalized.customFields);

    const unnamed = normalizeMetaLeadPayload({
      id: "lead_unnamed",
      field_data: [],
    });
    assert.equal(unnamed.name, "Unnamed Lead");
  });

  it("processes pending meta_lead_retrieval job, enriches local hierarchy, stages ad_incoming_leads, and creates zero CRM leads", async () => {
    const leadsBefore = await db.select({ id: leads.id }).from(leads);

    const webhookEventId = "wh-evt-2601";
    const jobId = "sync-job-2601";
    await db.insert(adWebhookEvents).values({
      id: webhookEventId,
      platform: "meta",
      connectionId,
      accountId: pageAccountId,
      eventId: `meta:leadgen:${TEST_LEAD_1}`,
      externalLeadId: TEST_LEAD_1,
      payload: JSON.stringify({ leadgen_id: TEST_LEAD_1 }),
      status: "queued",
    });

    await db.insert(adSyncJobs).values({
      id: jobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      webhookEventId,
      idempotencyKey: `meta:lead_retrieval:${TEST_LEAD_1}`,
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: TEST_LEAD_1,
        formId: "form_ext_2601",
        adId: "ad_ext_2601",
      }),
    });

    let requestedUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          id: TEST_LEAD_1,
          created_time: "2026-12-07T06:30:00+0000",
          ad_id: "ad_ext_2601",
          form_id: "form_ext_2601",
          field_data: [
            { name: "full_name", values: ["Priya Sharma"] },
            { name: "phone_number", values: ["+91 98220 11223"] },
            { name: "email", values: ["priya@example.com"] },
            { name: "preferred_system", values: ["5kW On-Grid"] },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const summary = await processPendingMetaLeadRetrievalJobs({
      limit: 10,
      triggeredByUserId: TEST_USER_ID,
    });

    assert.equal(summary.claimed, 1);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.retried, 0);
    assert.equal(summary.failed, 0);
    assert.equal(summary.lockedOut, false);
    assert.ok(requestedUrl.includes(`/${TEST_LEAD_1}?`));
    assert.ok(requestedUrl.includes("access_token=page_secret_token_26_xyz"));
    assert.ok(requestedUrl.includes("appsecret_proof="));

    const [staged] = await db
      .select()
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "meta"),
          eq(adIncomingLeads.externalLeadId, TEST_LEAD_1)
        )
      )
      .limit(1);

    assert.ok(staged);
    assert.equal(staged.status, "pending");
    assert.equal(staged.campaignId, localCampaignId);
    assert.equal(staged.formId, localFormId);

    const parsedNorm = JSON.parse(staged.normalizedPayload!);
    assert.equal(parsedNorm.name, "Priya Sharma");
    assert.equal(parsedNorm.phone, "9822011223");
    assert.equal(parsedNorm.email, "priya@example.com");
    assert.equal(parsedNorm.campaignName, "Summer Solar Campaign");
    assert.equal(parsedNorm.formName, "Solar Rooftop Enquiry Form");

    const [jobRow] = await db.select().from(adSyncJobs).where(eq(adSyncJobs.id, jobId)).limit(1);
    assert.equal(jobRow.status, "completed");

    const [whRow] = await db
      .select()
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.id, webhookEventId))
      .limit(1);
    assert.equal(whRow.status, "processed");

    // Verify no PII or tokens in ad_sync_logs
    const logs = await db.select().from(adSyncLogs).where(eq(adSyncLogs.syncJobId, jobId));
    assert.equal(logs.length, 1);
    const serializedLogs = JSON.stringify(logs);
    assert.ok(!serializedLogs.includes("9822011223"));
    assert.ok(!serializedLogs.includes("priya@example.com"));
    assert.ok(!serializedLogs.includes("page_secret_token_26_xyz"));

    // Verify CRM leads table was NOT modified
    const leadsAfter = await db.select({ id: leads.id }).from(leads);
    assert.equal(leadsAfter.length, leadsBefore.length);
  });

  it("enforces idempotency when retrieving the same externalLeadId multiple times", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: TEST_LEAD_1,
          created_time: "2026-12-07T06:30:00+0000",
          field_data: [{ name: "full_name", values: ["Priya Sharma Updated"] }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    const res = await retrieveAndStageSingleMetaLead(TEST_USER_ID, {
      leadgenId: TEST_LEAD_1,
      pageExternalId: TEST_PAGE_ID,
    });

    assert.equal(res.created, false);

    const rows = await db
      .select({ id: adIncomingLeads.id })
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "meta"),
          eq(adIncomingLeads.externalLeadId, TEST_LEAD_1)
        )
      );
    assert.equal(rows.length, 1);
  });

  it("retries transient Meta Graph API failures with backoff and fails permanently on token expiration", async () => {
    const retryJobId = "sync-job-2602";
    await db.insert(adSyncJobs).values({
      id: retryJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `meta:lead_retrieval:${TEST_LEAD_2}`,
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: TEST_LEAD_2,
      }),
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "Rate limit", code: 17 } }), {
        status: 429,
      })) as typeof fetch;

    const retrySummary = await processPendingMetaLeadRetrievalJobs({ limit: 5 });
    assert.equal(retrySummary.retried, 1);
    assert.equal(retrySummary.failed, 0);

    const [retryJob] = await db
      .select()
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, retryJobId))
      .limit(1);
    assert.equal(retryJob.status, "retrying");
    assert.equal(retryJob.retryCount, 1);

    // Now test permanent token expiry (code 190) on a separate pending job
    const expiredJobId = "sync-job-2603";
    await db.insert(adSyncJobs).values({
      id: expiredJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `meta:lead_retrieval:${TEST_LEAD_3}`,
      status: "pending",
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: TEST_LEAD_3,
      }),
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "Invalid OAuth token", code: 190 } }), {
        status: 401,
      })) as typeof fetch;

    const expiredSummary = await processPendingMetaLeadRetrievalJobs({ limit: 5 });
    assert.equal(expiredSummary.failed, 1);

    const [expiredJob] = await db
      .select()
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, expiredJobId))
      .limit(1);
    assert.equal(expiredJob.status, "failed");
    assert.equal(expiredJob.retryCount, 1);
  });

  it("recovers stale running worker lease and lists incoming leads preview", async () => {
    const staleJobId = "sync-job-2604";
    await db.insert(adSyncJobs).values({
      id: staleJobId,
      platform: "meta",
      jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
      idempotencyKey: `meta:lead_retrieval:${TEST_LEAD_4}`,
      status: "running",
      lockOwnerId: "dead-worker",
      startedAt: new Date(Date.now() - 10 * 60_000),
      leaseExpiresAt: new Date(Date.now() - 5 * 60_000),
      metadata: JSON.stringify({
        connectionId,
        accountId: pageAccountId,
        pageId: TEST_PAGE_ID,
        leadgenId: TEST_LEAD_4,
      }),
    });

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: TEST_LEAD_4,
          field_data: [{ name: "full_name", values: ["Recovered Lead"] }],
        }),
        { status: 200 }
      )) as typeof fetch;

    const summary = await processPendingMetaLeadRetrievalJobs({ limit: 5 });
    assert.equal(summary.succeeded, 1);

    const preview = await getMetaIncomingLeadsPreview({ page: 1, limit: 10 });
    assert.ok(preview.items.some((item) => item.externalLeadId === TEST_LEAD_4));
  });
});
