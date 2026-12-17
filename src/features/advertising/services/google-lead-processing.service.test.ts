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
  leadStages,
  leads,
  notifications,
  roles,
  users,
} from "@/db/schema";
import { GOOGLE_LEAD_PROCESSING_JOB_TYPE } from "../constants/google.constants";
import { upsertGoogleIncomingLead } from "../repositories/google-lead-retrieval.repository";
import {
  processPendingGoogleLeadProcessingJobs,
  processSingleStagedGoogleLead,
} from "./google-lead-processing.service";
import type { NormalizedLead } from "../types";

const TEST_ROLE_ID = 999017;
const TEST_USER_ADMIN_ID = "test-google-proc-admin-1";
const TEST_USER_REP_AD_ID = "test-google-proc-rep-ad-1";
const TEST_USER_REP_CAMP_ID = "test-google-proc-rep-camp-1";
const TEST_EXT_LEAD_IDS = [
  "glead_proc_01",
  "glead_proc_02",
  "glead_proc_03_dup_phone",
  "glead_proc_04_dup_email",
  "glead_proc_05_quarantine",
  "glead_proc_06_malformed",
  "glead_proc_07_retry",
  "glead_proc_08_stale",
];

async function cleanupFixtures() {
  const incomingRows = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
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
    const procKeys = [
      ...incomingIds,
      ...incomingIds.map((id) => `google:lead_processing:${id}`),
    ];
    const jobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          eq(adSyncJobs.jobType, GOOGLE_LEAD_PROCESSING_JOB_TYPE),
          inArray(adSyncJobs.idempotencyKey, procKeys)
        )
      );
    const jobIds = jobs.map((j) => j.id);
    if (jobIds.length > 0) {
      await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, jobIds));
      await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, jobIds));
    }
  }

  const syntheticJobs = await db
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_LEAD_PROCESSING_JOB_TYPE),
        inArray(adSyncJobs.idempotencyKey, [
          "nonexistent-google-incoming-lead-id",
          "test-google-stale-job-key",
        ])
      )
    );
  if (syntheticJobs.length > 0) {
    const jobIds = syntheticJobs.map((j) => j.id);
    await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, jobIds));
    await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, jobIds));
  }

  await db
    .delete(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        inArray(adIncomingLeads.externalLeadId, TEST_EXT_LEAD_IDS)
      )
    );

  if (crmLeadIds.length > 0) {
    await db.delete(activities).where(inArray(activities.leadId, crmLeadIds));
    await db
      .delete(notifications)
      .where(inArray(notifications.referenceId, crmLeadIds));
    await db.delete(leads).where(inArray(leads.id, crmLeadIds));
  }

  await db
    .delete(activities)
    .where(
      inArray(activities.userId, [
        TEST_USER_ADMIN_ID,
        TEST_USER_REP_AD_ID,
        TEST_USER_REP_CAMP_ID,
      ])
    );
  await db
    .delete(notifications)
    .where(
      inArray(notifications.recipientId, [
        TEST_USER_ADMIN_ID,
        TEST_USER_REP_AD_ID,
        TEST_USER_REP_CAMP_ID,
      ])
    );

  await db
    .delete(adCampaignAssignments)
    .where(
      inArray(adCampaignAssignments.userId, [
        TEST_USER_REP_AD_ID,
        TEST_USER_REP_CAMP_ID,
      ])
    );

  await db
    .delete(adAds)
    .where(
      inArray(adAds.externalAdId, ["gad_proc_override_1", "gad_proc_camp_only_1"])
    );
  await db
    .delete(adAdGroups)
    .where(eq(adAdGroups.externalAdGroupId, "gadgroup_proc_1"));
  await db
    .delete(adCampaigns)
    .where(eq(adCampaigns.externalCampaignId, "gcamp_proc_1"));
  await db
    .delete(adLeadForms)
    .where(eq(adLeadForms.externalFormId, "gform_proc_1"));

  await db
    .delete(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.externalAccountId, "9990001112")
      )
    );

  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.connectedById, TEST_USER_ADMIN_ID));
  const connIds = conns.map((c) => c.id);
  if (connIds.length > 0) {
    await db
      .delete(adPlatformAccounts)
      .where(inArray(adPlatformAccounts.connectionId, connIds));
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.id, connIds));
  }

  await db
    .delete(auditLogs)
    .where(
      inArray(auditLogs.userId, [
        TEST_USER_ADMIN_ID,
        TEST_USER_REP_AD_ID,
        TEST_USER_REP_CAMP_ID,
      ])
    );
  await db
    .delete(users)
    .where(
      inArray(users.id, [
        TEST_USER_ADMIN_ID,
        TEST_USER_REP_AD_ID,
        TEST_USER_REP_CAMP_ID,
      ])
    );
}

function makeNormalizedLead(
  overrides: Partial<NormalizedLead> & Pick<NormalizedLead, "externalLeadId" | "name">
): NormalizedLead {
  return {
    phone: null,
    email: null,
    company: null,
    requirements: null,
    notes: null,
    platform: "google",
    campaignId: null,
    campaignName: null,
    adGroupId: null,
    adGroupName: null,
    adId: null,
    adName: null,
    formId: null,
    formName: null,
    submittedAt: null,
    customFields: {},
    ...overrides,
  };
}

async function waitForNotification(referenceId: string, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.referenceId, referenceId))
      .limit(1);
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return undefined;
}

describe("google-lead-processing.service", { concurrency: 1 }, () => {
  let connId: string = crypto.randomUUID();
  let createdConn = false;
  const accountId = crypto.randomUUID();
  const campaignId = crypto.randomUUID();
  const adGroupId = crypto.randomUUID();
  const adOverrideId = crypto.randomUUID();
  const adCampOnlyId = crypto.randomUUID();
  const formId = crypto.randomUUID();
  const now = new Date();

  before(async () => {
    await cleanupFixtures();

    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        code: `test_gproc_role_${TEST_ROLE_ID}`,
        name: "Test Google Processing Role",
      })
      .onConflictDoNothing();

    await db
      .insert(leadStages)
      .values({
        id: 1,
        code: "new_lead",
        name: "New Lead",
        order: 1,
      })
      .onConflictDoNothing();

    await db.insert(users).values([
      {
        id: TEST_USER_ADMIN_ID,
        email: `gproc.admin.${Date.now()}@example.in`,
        name: "Google Proc Admin",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_USER_REP_AD_ID,
        email: `gproc.rep.ad.${Date.now()}@example.in`,
        name: "Google Ad Rep",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_USER_REP_CAMP_ID,
        email: `gproc.rep.camp.${Date.now()}@example.in`,
        name: "Google Campaign Rep",
        passwordHash: "hash",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
    ]);

    const [existingConn] = await db
      .select({ id: adPlatformConnections.id })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.platform, "google"))
      .limit(1);

    if (existingConn) {
      connId = existingConn.id;
    } else {
      await db.insert(adPlatformConnections).values({
        id: connId,
        platform: "google",
        ownershipType: "ahs",
        name: "Test Google Ads MCC",
        status: "connected",
        connectedById: TEST_USER_ADMIN_ID,
        createdAt: now,
        updatedAt: now,
      });
      createdConn = true;
    }

    await db.insert(adPlatformAccounts).values({
      id: accountId,
      connectionId: connId,
      platform: "google",
      externalAccountId: "9990001112",
      name: "Test Google Child Account",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adCampaigns).values({
      id: campaignId,
      accountId,
      platform: "google",
      externalCampaignId: "gcamp_proc_1",
      name: "Google Solar Search 2026",
      status: "ENABLED",
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adAdGroups).values({
      id: adGroupId,
      campaignId,
      externalAdGroupId: "gadgroup_proc_1",
      name: "Solar Commercial Ad Group",
      status: "ENABLED",
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adAds).values([
      {
        id: adOverrideId,
        adGroupId,
        externalAdId: "gad_proc_override_1",
        name: "Ad Override",
        status: "ENABLED",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: adCampOnlyId,
        adGroupId,
        externalAdId: "gad_proc_camp_only_1",
        name: "Ad Campaign Fallback",
        status: "ENABLED",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await db.insert(adLeadForms).values({
      id: formId,
      accountId,
      platform: "google",
      externalFormId: "gform_proc_1",
      name: "Solar Lead Form",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(adCampaignAssignments).values({
      id: crypto.randomUUID(),
      campaignId,
      adId: null,
      userId: TEST_USER_REP_CAMP_ID,
      allocatedPercentage: 100,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(adCampaignAssignments).values({
      id: crypto.randomUUID(),
      campaignId: null,
      adId: adOverrideId,
      userId: TEST_USER_REP_AD_ID,
      allocatedPercentage: 100,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  after(async () => {
    await db
      .delete(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, accountId));
    if (createdConn) {
      await db
        .delete(adPlatformConnections)
        .where(eq(adPlatformConnections.id, connId));
    }
    await cleanupFixtures();
  });

  it("creates a CRM lead with ad-override assignment, customQuestions, GCLID, audit, and notification", async () => {
    const uniqueTag = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const uniquePhone = `91${Math.floor(10000000 + Math.random() * 90000000)}`;
    const normalized = makeNormalizedLead({
      externalLeadId: "glead_proc_01",
      name: "Rohan Kulkarni",
      phone: uniquePhone,
      email: `rohan.kulkarni.${uniqueTag}@example.in`,
      company: "Kulkarni Logistics",
      requirements: "100kW Rooftop Solar",
      campaignId: "gcamp_proc_1",
      campaignName: "Google Solar Search 2026",
      adId: "gad_proc_override_1",
      formId: "gform_proc_1",
      customFields: {
        source: "api",
        gclId: "EAIaIQobChMI_proc_01",
        customQuestions: [
          { question: "Roof Area", answer: "12000 sq ft" },
        ],
      },
    });

    const staged = await upsertGoogleIncomingLead({
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_01",
      rawPayloadJson: JSON.stringify({ id: "glead_proc_01" }),
      normalizedPayload: normalized,
    });

    const summary = await processPendingGoogleLeadProcessingJobs({
      limit: 10,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });

    assert.equal(summary.claimed >= 1, true);
    assert.equal(summary.processed, 1);

    const [incoming] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.id, staged.incomingLeadId))
      .limit(1);

    assert.equal(incoming.status, "processed");
    assert.ok(incoming.crmLeadId);

    const [crmLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, incoming.crmLeadId!))
      .limit(1);

    assert.equal(crmLead.ownerId, TEST_USER_REP_AD_ID);
    assert.equal(crmLead.source, "Google Ads: Google Solar Search 2026");
    assert.ok(crmLead.notes?.includes("- Roof Area: 12000 sq ft"));
    assert.ok(crmLead.notes?.includes("Google Click ID (GCLID): EAIaIQobChMI_proc_01"));

    const notif = await waitForNotification(crmLead.id);
    assert.ok(notif);
    assert.equal(notif.recipientId, TEST_USER_REP_AD_ID);

    const idempotent = await processSingleStagedGoogleLead({
      incomingLeadId: staged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(idempotent.outcome, "already_processed");
    assert.equal(idempotent.crmLeadId, crmLead.id);
  });

  it("falls back to campaign assignment and detects duplicates by phone and email", async () => {
    const uniqueTag = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const uniquePhone = `92${Math.floor(10000000 + Math.random() * 90000000)}`;
    const uniqueEmail = `meera.nair.${uniqueTag}@example.in`;
    const uniqueNormalized = makeNormalizedLead({
      externalLeadId: "glead_proc_02",
      name: "Meera Nair",
      phone: uniquePhone,
      email: uniqueEmail,
      campaignId: "gcamp_proc_1",
      campaignName: "Google Solar Search 2026",
      adId: "gad_proc_camp_only_1",
      formId: "gform_proc_1",
    });

    const stagedUnique = await upsertGoogleIncomingLead({
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_02",
      rawPayloadJson: JSON.stringify({ id: "glead_proc_02" }),
      normalizedPayload: uniqueNormalized,
    });

    const uniqueResult = await processSingleStagedGoogleLead({
      incomingLeadId: stagedUnique.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(uniqueResult.outcome, "processed");
    assert.equal(uniqueResult.assignedOwnerId, TEST_USER_REP_CAMP_ID);
    await waitForNotification(uniqueResult.crmLeadId!);

    const dupPhoneStaged = await upsertGoogleIncomingLead({
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_03_dup_phone",
      rawPayloadJson: JSON.stringify({ id: "glead_proc_03_dup_phone" }),
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "glead_proc_03_dup_phone",
        name: "Meera Nair Repeat",
        phone: uniquePhone,
        email: `other.email.${uniqueTag}@example.in`,
      }),
    });

    const dupPhoneRes = await processSingleStagedGoogleLead({
      incomingLeadId: dupPhoneStaged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(dupPhoneRes.outcome, "duplicate_detected");
    assert.equal(dupPhoneRes.duplicateOfLeadId, uniqueResult.crmLeadId);

    const dupEmailStaged = await upsertGoogleIncomingLead({
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_04_dup_email",
      rawPayloadJson: JSON.stringify({ id: "glead_proc_04_dup_email" }),
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "glead_proc_04_dup_email",
        name: "Meera Nair Email Repeat",
        phone: `93${Math.floor(10000000 + Math.random() * 90000000)}`,
        email: uniqueEmail,
      }),
    });

    const dupEmailRes = await processSingleStagedGoogleLead({
      incomingLeadId: dupEmailStaged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(dupEmailRes.outcome, "duplicate_detected");
    assert.equal(dupEmailRes.duplicateOfLeadId, uniqueResult.crmLeadId);

    const idempotentDup = await processSingleStagedGoogleLead({
      incomingLeadId: dupEmailStaged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(idempotentDup.outcome, "already_duplicate");
  });

  it("quarantines staged Google leads with missing contact identity or malformed payload", async () => {
    const noContactStaged = await upsertGoogleIncomingLead({
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_05_quarantine",
      rawPayloadJson: JSON.stringify({ id: "glead_proc_05_quarantine" }),
      normalizedPayload: makeNormalizedLead({
        externalLeadId: "glead_proc_05_quarantine",
        name: "Unnamed Lead",
        phone: null,
        email: null,
      }),
    });

    const quarantineRes = await processSingleStagedGoogleLead({
      incomingLeadId: noContactStaged.incomingLeadId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(quarantineRes.outcome, "quarantined");

    const malformedId = crypto.randomUUID();
    await db.insert(adIncomingLeads).values({
      id: malformedId,
      platform: "google",
      connectionId: connId,
      accountId,
      campaignId,
      formId,
      externalLeadId: "glead_proc_06_malformed",
      rawPayload: "{}",
      normalizedPayload: "{not-valid-json",
      status: "pending",
      createdAt: new Date(),
    });

    const malformedRes = await processSingleStagedGoogleLead({
      incomingLeadId: malformedId,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });
    assert.equal(malformedRes.outcome, "quarantined");
    assert.equal(malformedRes.reason, "Malformed JSON in normalizedPayload.");
  });

  it("recovers stale leases and marks missing incomingLeadId jobs permanently failed", async () => {
    const missingJobId = crypto.randomUUID();
    await db.insert(adSyncJobs).values({
      id: missingJobId,
      platform: "google",
      jobType: GOOGLE_LEAD_PROCESSING_JOB_TYPE,
      idempotencyKey: "nonexistent-google-incoming-lead-id",
      status: "running",
      lockOwnerId: "dead-worker",
      leaseExpiresAt: new Date(Date.now() - 60_000),
      startedAt: new Date(Date.now() - 120_000),
      retryCount: 0,
      metadata: JSON.stringify({
        incomingLeadId: "nonexistent-google-incoming-lead-id",
      }),
      createdAt: new Date(Date.now() - 120_000),
      updatedAt: new Date(Date.now() - 120_000),
    });

    const summary = await processPendingGoogleLeadProcessingJobs({
      limit: 5,
      triggeredByUserId: TEST_USER_ADMIN_ID,
    });

    assert.equal(summary.claimed >= 1, true);
    assert.equal(summary.failed >= 1, true);

    const [jobRow] = await db
      .select()
      .from(adSyncJobs)
      .where(eq(adSyncJobs.id, missingJobId))
      .limit(1);

    assert.equal(jobRow.status, "failed");
    assert.ok(jobRow.errorMessage?.includes("not found"));
  });
});
