import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  adAdGroups,
  adAds,
  adCampaignAssignments,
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
import { META_LEAD_PROCESSING_JOB_TYPE } from "../constants/meta.constants";
import { upsertMetaIncomingLead } from "../repositories/meta-lead-retrieval.repository";
import {
  processPendingMetaLeadProcessingJobs,
  processSingleStagedMetaLead,
} from "./meta-lead-processing.service";
import type { NormalizedLead } from "../types";

const TEST_ROLE_ID = 999007;
const TEST_USER_ADMIN_ID = "test-meta-proc-admin-1";
const TEST_USER_REP_AD_ID = "test-meta-proc-rep-ad-1";
const TEST_USER_REP_CAMP_ID = "test-meta-proc-rep-camp-1";
const TEST_CUSTOMER_ID = "test-meta-proc-cust-1";
const TEST_EXT_LEAD_IDS = [
  "leadgen_proc_01",
  "leadgen_proc_02",
  "leadgen_proc_03_dup_phone",
  "leadgen_proc_04_dup_email",
  "leadgen_proc_05_soft_del",
  "leadgen_proc_06_quarantine",
  "leadgen_proc_07_partial",
  "leadgen_proc_08_conc",
];

async function cleanupFixtures() {
  const incomingRows = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, TEST_EXT_LEAD_IDS)
      )
    );

  const incomingIds = incomingRows.map((r) => r.id);
  const crmLeadIds = incomingRows
    .map((r) => r.crmLeadId)
    .filter((id): id is string => Boolean(id));

  const extraLeads = await db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.createdById, TEST_USER_ADMIN_ID));
  for (const l of extraLeads) {
    if (!crmLeadIds.includes(l.id)) crmLeadIds.push(l.id);
  }

  if (incomingIds.length > 0) {
    const jobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_LEAD_PROCESSING_JOB_TYPE),
          inArray(adSyncJobs.idempotencyKey, incomingIds)
        )
      );
    const jobIds = jobs.map((j) => j.id);
    if (jobIds.length > 0) {
      await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, jobIds));
      await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, jobIds));
    }
  }

  await db
    .delete(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        inArray(adIncomingLeads.externalLeadId, TEST_EXT_LEAD_IDS)
      )
    );

  if (crmLeadIds.length > 0) {
    await db.delete(activities).where(inArray(activities.leadId, crmLeadIds));
    await db.delete(notifications).where(inArray(notifications.referenceId, crmLeadIds));
    await db.delete(leads).where(inArray(leads.id, crmLeadIds));
  }

  await db
    .delete(adCampaignAssignments)
    .where(
      inArray(adCampaignAssignments.userId, [TEST_USER_REP_AD_ID, TEST_USER_REP_CAMP_ID])
    );

  await db.delete(adAds).where(inArray(adAds.externalAdId, ["ad_proc_override_1", "ad_proc_camp_only_1"]));
  await db.delete(adAdGroups).where(eq(adAdGroups.externalAdGroupId, "adset_proc_1"));
  await db.delete(adCampaigns).where(eq(adCampaigns.externalCampaignId, "camp_proc_1"));
  await db.delete(adLeadForms).where(eq(adLeadForms.externalFormId, "form_proc_1"));

  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.customerId, TEST_CUSTOMER_ID));
  const connIds = conns.map((c) => c.id);
  if (connIds.length > 0) {
    await db.delete(adPlatformAccounts).where(inArray(adPlatformAccounts.connectionId, connIds));
    await db.delete(adPlatformConnections).where(inArray(adPlatformConnections.id, connIds));
  }

  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_USER_ADMIN_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db
    .delete(users)
    .where(inArray(users.id, [TEST_USER_ADMIN_ID, TEST_USER_REP_AD_ID, TEST_USER_REP_CAMP_ID]));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

function makeNormalizedLead(overrides: Partial<NormalizedLead> = {}): NormalizedLead {
  return {
    platform: "meta",
    externalLeadId: "leadgen_proc_01",
    name: "Priya Sharma",
    company: "Sharma Solar",
    phone: "9876500001",
    email: "priya.proc@test.invalid",
    requirements: null,
    notes: null,
    campaignId: null,
    campaignName: "Proc Campaign Alpha",
    adGroupId: null,
    adGroupName: null,
    adId: "ad_proc_override_1",
    adName: "Proc Ad 1",
    formId: null,
    formName: "Solar Quote Form",
    customFields: {
      fieldData: [
        { name: "full_name", values: ["Priya Sharma"] },
        { name: "phone_number", values: ["+919876500001"] },
        { name: "roof_area_sqft", values: ["1800"] },
        { name: "city", values: ["Pune"] },
      ],
    },
    ...overrides,
  };
}

describe("Phase 2.7 — Meta Lead Processing & CRM Integration", () => {
  let connectionId = "";
  let accountId = "";
  let campaignId = "";
  let formId = "";
  let adOverrideInternalId = "";
  let defaultStageId = 1;

  before(async () => {
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Meta Proc Role",
      code: "test_meta_proc_role",
      description: "Test role for Phase 2.7",
    });

    await db.insert(users).values([
      {
        id: TEST_USER_ADMIN_ID,
        name: "Test Proc Admin",
        email: "proc-admin@test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_USER_REP_AD_ID,
        name: "Ad Override Rep",
        email: "proc-rep-ad@test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_USER_REP_CAMP_ID,
        name: "Campaign Rep",
        email: "proc-rep-camp@test.invalid",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
    ]);

    await db.insert(customers).values({
      id: TEST_CUSTOMER_ID,
      name: "Test Proc Customer",
      ownerId: TEST_USER_ADMIN_ID,
      status: "active",
    });

    const [stage] = await db.select({ id: leadStages.id }).from(leadStages).limit(1);
    if (stage) defaultStageId = stage.id;

    connectionId = crypto.randomUUID();
    await db.insert(adPlatformConnections).values({
      id: connectionId,
      platform: "meta",
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
      name: "Test Meta Proc Conn",
      status: "connected",
      connectedById: TEST_USER_ADMIN_ID,
    });

    accountId = crypto.randomUUID();
    await db.insert(adPlatformAccounts).values({
      id: accountId,
      connectionId,
      platform: "meta",
      assetType: "page",
      externalAccountId: "page_proc_1",
      name: "Test Proc Page",
      status: "connected",
    });

    campaignId = crypto.randomUUID();
    await db.insert(adCampaigns).values({
      id: campaignId,
      accountId,
      platform: "meta",
      externalCampaignId: "camp_proc_1",
      name: "Proc Campaign Alpha",
      status: "ACTIVE",
    });

    const adGroupId = crypto.randomUUID();
    await db.insert(adAdGroups).values({
      id: adGroupId,
      campaignId,
      externalAdGroupId: "adset_proc_1",
      name: "Proc AdSet 1",
      status: "ACTIVE",
    });

    formId = crypto.randomUUID();
    await db.insert(adLeadForms).values({
      id: formId,
      accountId,
      platform: "meta",
      externalFormId: "form_proc_1",
      name: "Solar Quote Form",
      status: "ACTIVE",
    });

    adOverrideInternalId = crypto.randomUUID();
    await db.insert(adAds).values([
      {
        id: adOverrideInternalId,
        adGroupId,
        leadFormId: formId,
        externalAdId: "ad_proc_override_1",
        name: "Proc Ad Override",
        status: "ACTIVE",
      },
      {
        id: crypto.randomUUID(),
        adGroupId,
        leadFormId: formId,
        externalAdId: "ad_proc_camp_only_1",
        name: "Proc Ad Campaign Fallback",
        status: "ACTIVE",
      },
    ]);

    // 3-tier assignment rules: Ad override -> TEST_USER_REP_AD_ID; Campaign -> TEST_USER_REP_CAMP_ID
    await db.insert(adCampaignAssignments).values([
      {
        id: crypto.randomUUID(),
        campaignId: null,
        adId: adOverrideInternalId,
        method: "single",
        userId: TEST_USER_REP_AD_ID,
        allocatedPercentage: 100,
        assignedCount: 0,
        isActive: true,
      },
      {
        id: crypto.randomUUID(),
        campaignId,
        adId: null,
        method: "single",
        userId: TEST_USER_REP_CAMP_ID,
        allocatedPercentage: 100,
        assignedCount: 0,
        isActive: true,
      },
    ]);
  });

  after(async () => {
    await cleanupFixtures();
  });

  it("1. Processes staged Meta lead into CRM lead with 3-tier ad assignment, custom fields, activity & notification", async () => {
    const staged = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_01",
      rawPayloadJson: JSON.stringify({ id: "leadgen_proc_01" }),
      normalizedPayload: makeNormalizedLead(),
    });

    const result = await processSingleStagedMetaLead({
      incomingLeadId: staged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });

    assert.equal(result.outcome, "processed");
    assert.ok(result.crmLeadId);
    assert.equal(result.assignedOwnerId, TEST_USER_REP_AD_ID);

    const [crmLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, result.crmLeadId!));
    assert.ok(crmLead);
    assert.equal(crmLead.name, "Priya Sharma");
    assert.equal(crmLead.source, "Meta Ads: Proc Campaign Alpha");
    assert.equal(crmLead.ownerId, TEST_USER_REP_AD_ID);
    assert.ok(crmLead.notes?.includes("roof_area_sqft: 1800"));
    assert.ok(crmLead.notes?.includes("city: Pune"));

    const [incomingRow] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.id, staged.incomingLeadId));
    assert.equal(incomingRow.status, "processed");
    assert.equal(incomingRow.crmLeadId, result.crmLeadId);

    const [notif] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.referenceId, result.crmLeadId!));
    assert.ok(notif);
    assert.equal(notif.recipientId, TEST_USER_REP_AD_ID);

    // Re-running on already-processed row is strictly idempotent
    const secondRun = await processSingleStagedMetaLead({
      incomingLeadId: staged.incomingLeadId,
    });
    assert.equal(secondRun.outcome, "already_processed");
    assert.equal(secondRun.crmLeadId, result.crmLeadId);
  });

  it("2. Falls back to Campaign assignment when Ad has no override", async () => {
    const staged = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_02",
      rawPayloadJson: JSON.stringify({ id: "leadgen_proc_02" }),
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_02",
        phone: "9876500002",
        email: "camp.fallback@test.invalid",
        adId: "ad_proc_camp_only_1",
      }),
    });

    const result = await processSingleStagedMetaLead({
      incomingLeadId: staged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });

    assert.equal(result.outcome, "processed");
    assert.equal(result.assignedOwnerId, TEST_USER_REP_CAMP_ID);
  });

  it("3. Detects duplicates by phone (+91 variant) and email, and excludes soft-deleted CRM leads", async () => {
    // Phone duplicate against leadgen_proc_01 (9876500001)
    const dupPhone = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_03_dup_phone",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_03_dup_phone",
        phone: "+919876500001",
        email: "other@test.invalid",
      }),
    });

    const resPhone = await processSingleStagedMetaLead({
      incomingLeadId: dupPhone.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(resPhone.outcome, "duplicate_detected");
    assert.ok(resPhone.duplicateOfLeadId);

    // Email duplicate (case-insensitive) against leadgen_proc_01
    const dupEmail = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_04_dup_email",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_04_dup_email",
        phone: "9876500099",
        email: "PRIYA.PROC@TEST.INVALID",
      }),
    });

    const resEmail = await processSingleStagedMetaLead({
      incomingLeadId: dupEmail.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(resEmail.outcome, "duplicate_detected");
    assert.ok(resEmail.duplicateOfLeadId);

    // Soft-deleted CRM lead must NOT block a new Meta submission
    const deletedLeadId = crypto.randomUUID();
    await db.insert(leads).values({
      id: deletedLeadId,
      name: "Deleted Lead",
      phone: "9876500055",
      email: "deleted.proc@test.invalid",
      priority: "medium",
      stageId: defaultStageId,
      createdById: TEST_USER_ADMIN_ID,
      status: "deleted",
      deletedAt: new Date(),
    });

    const freshAfterDelete = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_05_soft_del",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_05_soft_del",
        phone: "9876500055",
        email: "deleted.proc@test.invalid",
      }),
    });

    const resSoftDel = await processSingleStagedMetaLead({
      incomingLeadId: freshAfterDelete.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(resSoftDel.outcome, "processed");
    assert.ok(resSoftDel.crmLeadId);
    assert.notEqual(resSoftDel.crmLeadId, deletedLeadId);
  });

  it("4. Quarantines unusable leads and creates CRM leads for partial leads with name + custom fields", async () => {
    const emptyStaged = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_06_quarantine",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_06_quarantine",
        name: "Unnamed Lead",
        company: null,
        phone: null,
        email: null,
        customFields: undefined,
      }),
    });

    const quarantined = await processSingleStagedMetaLead({
      incomingLeadId: emptyStaged.incomingLeadId,
    });
    assert.equal(quarantined.outcome, "quarantined");
    assert.equal(quarantined.crmLeadId, null);

    const partialStaged = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_07_partial",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_07_partial",
        name: "Partial Lead Name",
        company: null,
        phone: null,
        email: null,
        customFields: {
          fieldData: [{ name: "preferred_callback", values: ["Evening"] }],
        },
      }),
    });

    const partialResult = await processSingleStagedMetaLead({
      incomingLeadId: partialStaged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(partialResult.outcome, "processed");
    assert.ok(partialResult.crmLeadId);
  });

  it("5. Processes enqueued jobs via processPendingMetaLeadProcessingJobs safely under concurrency", async () => {
    const staged = await upsertMetaIncomingLead({
      connectionId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "leadgen_proc_08_conc",
      rawPayloadJson: "{}",
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "leadgen_proc_08_conc",
        phone: "9876500088",
        email: "conc.proc@test.invalid",
      }),
    });

    const [w1, w2] = await Promise.all([
      processPendingMetaLeadProcessingJobs({ limit: 10, triggeredByUserId: TEST_USER_ADMIN_ID }),
      processPendingMetaLeadProcessingJobs({ limit: 10, triggeredByUserId: TEST_USER_ADMIN_ID }),
    ]);

    assert.ok(w1.processed + w2.processed >= 1);
    assert.equal(w1.failed + w2.failed, 0);

    const [row] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.id, staged.incomingLeadId));
    assert.equal(row.status, "processed");
    assert.ok(row.crmLeadId);
  });
});
