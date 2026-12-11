import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  adIncomingLeads,
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
  adWebhookEvents,
  auditLogs,
  leads,
  notifications,
} from "@/db/schema";
import { META_DEFAULT_GRAPH_API_VERSION } from "../../constants/meta.constants";
import { saveSelectedMetaAssets } from "../meta-discovery.service";
import { processPendingMetaLeadProcessingJobs } from "../meta-lead-processing.service";
import { processPendingMetaLeadRetrievalJobs } from "../meta-lead-retrieval.service";
import { syncMetaMetadata } from "../meta-sync.service";
import { upsertMetaConnection } from "../../repositories/meta-connection.repository";
import { encryptSecret } from "../../utils/encryption";
import { MOCK_META_AD_ACCOUNTS, MOCK_META_PAGES, MOCK_META_USER_PROFILE } from "./meta-asset-fixtures";
import { COMPREHENSIVE_META_LEADS } from "./meta-lead-fixtures";
import {
  assertMetaMockModeEnabled,
  getMetaMockScenario,
  getMetaMockServerCredentials,
  isMetaMockModeEnabled,
  resetMetaMockRuntimeState,
  setMetaMockScenario,
  type MetaMockScenario,
} from "./meta-mock-config";
import { dispatchMockWebhookToHandler } from "./meta-webhook.simulator";

export interface MetaMockStatusSummary {
  mockModeEnabled: boolean;
  scenario: MetaMockScenario;
  mockConnectionsCount: number;
  mockIncomingLeadsCount: number;
  availableSyntheticLeads: Array<{ id: string; label: string }>;
}

/**
 * Returns non-secret status of the development Meta Mock Environment.
 */
export async function getMetaMockStatusSummary(): Promise<MetaMockStatusSummary> {
  assertMetaMockModeEnabled();

  const [connCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(adPlatformConnections)
    .where(
      and(
        eq(adPlatformConnections.platform, "meta"),
        like(adPlatformConnections.metadata, '%"isMock":true%')
      )
    );

  const [leadCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        like(adIncomingLeads.externalLeadId, "leadgen_mock_%")
      )
    );

  return {
    mockModeEnabled: isMetaMockModeEnabled(),
    scenario: getMetaMockScenario(),
    mockConnectionsCount: Number(connCountRow?.count ?? 0),
    mockIncomingLeadsCount: Number(leadCountRow?.count ?? 0),
    availableSyntheticLeads: COMPREHENSIVE_META_LEADS.map((lead) => {
      const fullName =
        lead.field_data.find((f) => f.name === "full_name")?.values[0] ??
        lead.field_data.find((f) => f.name === "first_name")?.values[0] ??
        lead.id;
      return {
        id: lead.id,
        label: `${lead.id} (${fullName})`,
      };
    }),
  };
}

function isMockSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  if (code.includes("SQLITE_BUSY") || msg.includes("SQLITE_BUSY") || msg.includes("database is locked")) {
    return true;
  }
  return err.cause ? isMockSqliteBusy(err.cause) : false;
}

async function withMockSqliteRetry<T>(fn: () => Promise<T>, maxAttempts = 8): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isMockSqliteBusy(error) || attempt === maxAttempts) {
        throw error;
      }
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
  throw new Error("Unreachable");
}

/**
 * Deletes ONLY mock-tagged Meta connections, mock webhook events, mock incoming leads,
 * and CRM leads created from those mock incoming leads. Never touches real records.
 */
export async function resetMockMetaEnvironment(): Promise<{
  deletedConnections: number;
  deletedIncomingLeads: number;
  deletedCrmLeads: number;
}> {
  assertMetaMockModeEnabled();

  return withMockSqliteRetry(async () => {

  const mockConnections = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(
      and(
        eq(adPlatformConnections.platform, "meta"),
        like(adPlatformConnections.metadata, '%"isMock":true%')
      )
    );

  const mockIncoming = await db
    .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        like(adIncomingLeads.externalLeadId, "leadgen_mock_%")
      )
    );

  const incomingIds = mockIncoming.map((row) => row.id);
  const crmLeadIds = mockIncoming
    .map((row) => row.crmLeadId)
    .filter((id): id is string => Boolean(id));

  // Delete mock webhook events for mock leads
  const mockWebhookEvents = await db
    .select({ id: adWebhookEvents.id })
    .from(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "meta"),
        like(adWebhookEvents.externalLeadId, "leadgen_mock_%")
      )
    );
  const webhookIds = mockWebhookEvents.map((row) => row.id);

  // Clean up sync jobs tied to mock webhook events, incoming leads, or mock connections
  const idempotencyTargets = [
    ...incomingIds,
    ...webhookIds,
    ...mockConnections.map((c) => c.id),
  ];

  if (idempotencyTargets.length > 0) {
    const jobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(inArray(adSyncJobs.idempotencyKey, idempotencyTargets));
    const jobIds = jobs.map((j) => j.id);
    if (jobIds.length > 0) {
      await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, jobIds));
      await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, jobIds));
    }
  }

  if (webhookIds.length > 0) {
    const whJobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(inArray(adSyncJobs.webhookEventId, webhookIds));
    const whJobIds = whJobs.map((j) => j.id);
    if (whJobIds.length > 0) {
      await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, whJobIds));
      await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, whJobIds));
    }
  }

  const mockConnIds = mockConnections.map((c) => c.id);

  if (incomingIds.length > 0) {
    await db.delete(adIncomingLeads).where(inArray(adIncomingLeads.id, incomingIds));
  }

  if (webhookIds.length > 0) {
    await db.delete(adWebhookEvents).where(inArray(adWebhookEvents.id, webhookIds));
  }

  if (crmLeadIds.length > 0) {
    await db.delete(notifications).where(inArray(notifications.referenceId, crmLeadIds));
    await db.delete(activities).where(inArray(activities.leadId, crmLeadIds));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, crmLeadIds));
    await db.delete(leads).where(inArray(leads.id, crmLeadIds));
  }

  // Also clear any mock-era metadata sync / reconciliation jobs when resetting mock mode
  const metaSyncJobs = await db
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        inArray(adSyncJobs.jobType, ["meta_metadata_sync", "meta_reconciliation"])
      )
    );
  const metaSyncJobIds = metaSyncJobs.map((j) => j.id);
  if (metaSyncJobIds.length > 0) {
    await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, metaSyncJobIds));
    await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, metaSyncJobIds));
  }

  if (mockConnIds.length > 0) {
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.id, mockConnIds));
  }

  resetMetaMockRuntimeState();

  return {
    deletedConnections: mockConnIds.length,
    deletedIncomingLeads: incomingIds.length,
    deletedCrmLeads: crmLeadIds.length,
  };
  });
}

/**
 * Seeds an isolated AHS mock Meta connection, discovers/saves mock assets, and syncs metadata.
 */
export async function seedMockMetaEnvironment(userId: string) {
  assertMetaMockModeEnabled();

  await resetMockMetaEnvironment();

  const creds = getMetaMockServerCredentials();
  const encryptedAccessToken = encryptSecret(creds.userAccessToken);

  const connection = await upsertMetaConnection({
    ownershipScope: { ownershipType: "ahs", customerId: null },
    name: `Meta (${MOCK_META_USER_PROFILE.name}) [Mock]`,
    encryptedAccessToken,
    tokenExpiresAt: new Date(Date.now() + 5_184_000 * 1000),
    metadataJson: JSON.stringify({
      ownershipType: "ahs",
      metaUserId: MOCK_META_USER_PROFILE.id,
      metaUserName: MOCK_META_USER_PROFILE.name,
      grantedScopes: [
        "ads_read",
        "leads_retrieval",
        "pages_manage_ads",
        "pages_manage_metadata",
        "pages_read_engagement",
        "pages_show_list",
      ],
      dataAccessExpiresAt: Date.now() + 5_184_000 * 1000,
      tokenType: "long_lived_user",
      isMock: true,
    }),
    connectedById: userId,
  });

  await saveSelectedMetaAssets(
    userId,
    { ownershipType: "ahs", customerId: null },
    {
      selectedPageIds: MOCK_META_PAGES.map((p) => p.id),
      selectedAdAccountIds: MOCK_META_AD_ACCOUNTS.map((a) => a.id),
      expectedRevision: connection.updatedAt.getTime(),
    }
  );

  const syncResult = await syncMetaMetadata(userId, {
    ownershipType: "ahs",
    customerId: null,
  });

  return {
    connectionId: connection.id,
    graphApiVersion: creds.graphApiVersion || META_DEFAULT_GRAPH_API_VERSION,
    syncResult,
  };
}

/**
 * Simulates a signed Meta leadgen webhook delivery and processes it end-to-end.
 */
export async function simulateMockWebhookAndProcess(leadgenId: string) {
  assertMetaMockModeEnabled();

  const webhookResult = await dispatchMockWebhookToHandler({ leadgenId });
  const retrievalResult = await processPendingMetaLeadRetrievalJobs({ limit: 10 });
  const processingResult = await processPendingMetaLeadProcessingJobs({ limit: 10 });

  return {
    webhookResult,
    retrievalResult,
    processingResult,
  };
}

export function updateMockScenario(
  scenario: MetaMockScenario,
  transientFailures?: number
) {
  assertMetaMockModeEnabled();
  setMetaMockScenario(scenario, { transientFailures });
  return { scenario: getMetaMockScenario() };
}
