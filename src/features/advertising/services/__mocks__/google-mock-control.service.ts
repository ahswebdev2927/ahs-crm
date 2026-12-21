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
import {
  GOOGLE_ADS_REQUIRED_SCOPE,
  GOOGLE_OAUTH_SCOPES,
} from "../../constants/google.constants";
import { upsertGoogleConnection } from "../../repositories/google-connection.repository";
import { encryptSecretWithKey } from "../../utils/encryption";
import {
  discoverGoogleAccounts,
  saveSelectedGoogleAccounts,
} from "../google-discovery.service";
import { processPendingGoogleLeadProcessingJobs } from "../google-lead-processing.service";
import { processPendingGoogleLeadRetrievalJobs } from "../google-lead-retrieval.service";
import { getGoogleOAuthConfig } from "../google-oauth.service";
import { syncGoogleMetadata } from "../google-sync.service";
import {
  MOCK_GOOGLE_CHILD_ACCOUNTS,
  MOCK_GOOGLE_MCC_ACCOUNT,
} from "./google-account-fixtures";
import { COMPREHENSIVE_GOOGLE_LEADS } from "./google-lead-fixtures";
import {
  assertGoogleMockModeEnabled,
  getGoogleMockScenario,
  getGoogleMockServerCredentials,
  isGoogleMockModeEnabled,
  resetGoogleMockRuntimeState,
  setGoogleMockScenario,
  type GoogleMockScenario,
} from "./google-mock-config";
import { dispatchMockGoogleWebhookToHandler } from "./google-webhook.simulator";

export interface GoogleMockStatusSummary {
  mockModeEnabled: boolean;
  scenario: GoogleMockScenario;
  mockConnectionsCount: number;
  mockIncomingLeadsCount: number;
  availableSyntheticLeads: Array<{ id: string; label: string }>;
}

/**
 * Returns non-secret status of the development Google Ads Mock Environment.
 */
export async function getGoogleMockStatusSummary(): Promise<GoogleMockStatusSummary> {
  assertGoogleMockModeEnabled();

  const [connCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(adPlatformConnections)
    .where(
      and(
        eq(adPlatformConnections.platform, "google"),
        like(adPlatformConnections.metadata, '%"isMock":true%')
      )
    );

  const [leadCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        like(adIncomingLeads.externalLeadId, "glead_mock_%")
      )
    );

  return {
    mockModeEnabled: isGoogleMockModeEnabled(),
    scenario: getGoogleMockScenario(),
    mockConnectionsCount: Number(connCountRow?.count ?? 0),
    mockIncomingLeadsCount: Number(leadCountRow?.count ?? 0),
    availableSyntheticLeads: COMPREHENSIVE_GOOGLE_LEADS.map((lead) => ({
      id: lead.id,
      label: lead.label,
    })),
  };
}

function isMockSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  if (
    code.includes("SQLITE_BUSY") ||
    msg.includes("SQLITE_BUSY") ||
    msg.includes("database is locked")
  ) {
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
 * Deletes ONLY mock-tagged Google connections, mock webhook events, mock incoming leads,
 * and CRM leads created from those mock incoming leads. Never touches real records.
 */
export async function resetMockGoogleEnvironment(): Promise<{
  deletedConnections: number;
  deletedIncomingLeads: number;
  deletedCrmLeads: number;
}> {
  assertGoogleMockModeEnabled();

  return withMockSqliteRetry(async () => {
    const mockConnections = await db
      .select({ id: adPlatformConnections.id })
      .from(adPlatformConnections)
      .where(
        and(
          eq(adPlatformConnections.platform, "google"),
          like(adPlatformConnections.metadata, '%"isMock":true%')
        )
      );

    const mockIncoming = await db
      .select({ id: adIncomingLeads.id, crmLeadId: adIncomingLeads.crmLeadId })
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, "google"),
          like(adIncomingLeads.externalLeadId, "glead_mock_%")
        )
      );

    const incomingIds = mockIncoming.map((row) => row.id);
    const crmLeadIds = mockIncoming
      .map((row) => row.crmLeadId)
      .filter((id): id is string => Boolean(id));

    const mockWebhookEvents = await db
      .select({ id: adWebhookEvents.id })
      .from(adWebhookEvents)
      .where(
        and(
          eq(adWebhookEvents.platform, "google"),
          like(adWebhookEvents.externalLeadId, "glead_mock_%")
        )
      );
    const webhookIds = mockWebhookEvents.map((row) => row.id);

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

    const googleSyncJobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          inArray(adSyncJobs.jobType, ["google_metadata_sync", "google_reconciliation"])
        )
      );
    const mockLeadJobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "google"),
          like(adSyncJobs.metadata, "%glead_mock_%")
        )
      );
    const googleSyncJobIds = Array.from(
      new Set([...googleSyncJobs.map((j) => j.id), ...mockLeadJobs.map((j) => j.id)])
    );
    if (googleSyncJobIds.length > 0) {
      await db.delete(adSyncLogs).where(inArray(adSyncLogs.syncJobId, googleSyncJobIds));
      await db.delete(adSyncJobs).where(inArray(adSyncJobs.id, googleSyncJobIds));
    }

    if (mockConnIds.length > 0) {
      await db
        .delete(adPlatformConnections)
        .where(inArray(adPlatformConnections.id, mockConnIds));
    }

    resetGoogleMockRuntimeState();

    return {
      deletedConnections: mockConnIds.length,
      deletedIncomingLeads: incomingIds.length,
      deletedCrmLeads: crmLeadIds.length,
    };
  });
}

/**
 * Seeds an isolated AHS mock Google Ads MCC connection, discovers/saves mock child accounts, and syncs metadata.
 */
export async function seedMockGoogleEnvironment(userId: string) {
  assertGoogleMockModeEnabled();

  await resetMockGoogleEnvironment();

  const ahsScope = { ownershipType: "ahs" as const, customerId: null };
  const creds = getGoogleMockServerCredentials();
  const config = getGoogleOAuthConfig();

  const encryptedAccessToken = encryptSecretWithKey(
    creds.accessToken,
    config.GOOGLE_TOKEN_ENCRYPTION_KEY
  );
  const encryptedRefreshToken = encryptSecretWithKey(
    creds.refreshToken,
    config.GOOGLE_TOKEN_ENCRYPTION_KEY
  );

  const now = Date.now();
  const connection = await upsertGoogleConnection({
    ownershipScope: ahsScope,
    name: `Google Ads (${creds.googleUserEmail}) [Mock]`,
    encryptedAccessToken,
    encryptedRefreshToken,
    tokenExpiresAt: new Date(now + 3600 * 1000),
    metadataJson: JSON.stringify({
      ownershipType: "ahs",
      mccCustomerId: MOCK_GOOGLE_MCC_ACCOUNT.id,
      googleUserEmail: creds.googleUserEmail,
      googleUserSubject: "mock_google_sub_ahs",
      grantedScopes: [...GOOGLE_OAUTH_SCOPES, GOOGLE_ADS_REQUIRED_SCOPE],
      tokenType: "offline_oauth2",
      hasRefreshToken: true,
      lastTokenRefreshAt: now,
      lastHealthCheckAt: now,
      mccDescriptiveName: MOCK_GOOGLE_MCC_ACCOUNT.descriptiveName,
      mccVerifiedAt: now,
      mccVerificationError: null,
      isMock: true,
    }),
    connectedById: userId,
  });

  const discovery = await discoverGoogleAccounts(ahsScope);
  await saveSelectedGoogleAccounts(userId, ahsScope, {
    selectedAccountIds: MOCK_GOOGLE_CHILD_ACCOUNTS.filter((a) => a.accessible).map(
      (a) => a.id
    ),
    expectedRevision: discovery.revision,
  });

  const syncResult = await syncGoogleMetadata(userId, ahsScope);

  return {
    connectionId: connection.id,
    apiVersion: creds.apiVersion,
    syncResult,
  };
}

/**
 * Simulates a Google Ads Lead Form webhook delivery and processes retrieval + CRM promotion end-to-end.
 */
export async function simulateMockGoogleWebhookAndProcess(leadId: string) {
  assertGoogleMockModeEnabled();

  const webhookResult = await dispatchMockGoogleWebhookToHandler({ leadId });
  const retrievalResult = await processPendingGoogleLeadRetrievalJobs({ limit: 10 });
  const processingResult = await processPendingGoogleLeadProcessingJobs({ limit: 10 });

  return {
    webhookResult,
    retrievalResult,
    processingResult,
  };
}

export function updateGoogleMockScenario(
  scenario: GoogleMockScenario,
  transientFailures?: number
) {
  assertGoogleMockModeEnabled();
  setGoogleMockScenario(scenario, { transientFailures });
  return { scenario: getGoogleMockScenario() };
}
