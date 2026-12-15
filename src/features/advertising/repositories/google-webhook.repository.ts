import crypto from "crypto";
import { and, count, desc, eq, isNull, max, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adCampaigns,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adWebhookEvents,
} from "@/db/schema";
import { GOOGLE_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/google.constants";

export interface GoogleWebhookResolvedContext {
  connectionId: string | null;
  accountId: string | null;
  internalFormId: string | null;
  internalCampaignId: string | null;
}

export interface GoogleWebhookStatusSummary {
  configured: boolean;
  eventCounts: {
    queued: number;
    ignored: number;
    processed: number;
    failed: number;
    total: number;
  };
  pendingJobsCount: number;
  lastEventAt: Date | null;
}

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  if (
    code === "SQLITE_BUSY" ||
    msg.includes("SQLITE_BUSY") ||
    msg.includes("database is locked")
  ) {
    return true;
  }
  return err.cause ? isSqliteBusyError(err.cause) : false;
}

async function withSqliteBusyRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 6
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isSqliteBusyError(error) || attempt === maxAttempts) {
        throw error;
      }
      const delayMs = 20 * attempt + Math.floor(Math.random() * 25);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error("Unreachable");
}

/**
 * Resolves CRM connection, account, form, and campaign references from Google webhook IDs.
 * Falls back to the active AHS Google connection when form/campaign have not been synced yet.
 */
export async function resolveGoogleWebhookContext(input: {
  formExternalId: string;
  campaignExternalId?: string | null;
}): Promise<GoogleWebhookResolvedContext> {
  const formRows = await db
    .select({
      internalFormId: adLeadForms.id,
      formStatus: adLeadForms.status,
      accountId: adLeadForms.accountId,
      accountStatus: adPlatformAccounts.status,
      connectionId: adPlatformAccounts.connectionId,
      connectionStatus: adPlatformConnections.status,
    })
    .from(adLeadForms)
    .leftJoin(adPlatformAccounts, eq(adLeadForms.accountId, adPlatformAccounts.id))
    .leftJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(
      and(
        eq(adLeadForms.platform, "google"),
        eq(adLeadForms.externalFormId, input.formExternalId)
      )
    )
    .orderBy(desc(adLeadForms.updatedAt));

  const preferredForm =
    formRows.find(
      (r) =>
        r.connectionStatus === "connected" &&
        r.accountStatus === "active" &&
        r.formStatus !== "ARCHIVED"
    ) ??
    formRows.find((r) => r.formStatus !== "ARCHIVED") ??
    formRows[0] ??
    null;

  let preferredCampaign: {
    internalCampaignId: string;
    accountId: string | null;
    connectionId: string | null;
  } | null = null;

  if (input.campaignExternalId) {
    const campaignRows = await db
      .select({
        internalCampaignId: adCampaigns.id,
        campaignStatus: adCampaigns.status,
        accountId: adCampaigns.accountId,
        accountStatus: adPlatformAccounts.status,
        connectionId: adPlatformAccounts.connectionId,
        connectionStatus: adPlatformConnections.status,
      })
      .from(adCampaigns)
      .leftJoin(adPlatformAccounts, eq(adCampaigns.accountId, adPlatformAccounts.id))
      .leftJoin(
        adPlatformConnections,
        eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
      )
      .where(
        and(
          eq(adCampaigns.platform, "google"),
          eq(adCampaigns.externalCampaignId, input.campaignExternalId)
        )
      )
      .orderBy(desc(adCampaigns.updatedAt));

    const match =
      campaignRows.find(
        (r) =>
          r.connectionStatus === "connected" &&
          r.accountStatus === "active" &&
          r.campaignStatus !== "ARCHIVED"
      ) ??
      campaignRows.find((r) => r.campaignStatus !== "ARCHIVED") ??
      campaignRows[0] ??
      null;

    if (match) {
      preferredCampaign = {
        internalCampaignId: match.internalCampaignId,
        accountId: match.accountId ?? null,
        connectionId: match.connectionId ?? null,
      };
    }
  }

  let connectionId =
    preferredForm?.connectionId ?? preferredCampaign?.connectionId ?? null;
  const accountId =
    preferredForm?.accountId ?? preferredCampaign?.accountId ?? null;

  if (!connectionId) {
    const [ahsConn] = await db
      .select({ id: adPlatformConnections.id })
      .from(adPlatformConnections)
      .where(
        and(
          eq(adPlatformConnections.platform, "google"),
          eq(adPlatformConnections.ownershipType, "ahs"),
          isNull(adPlatformConnections.customerId),
          eq(adPlatformConnections.status, "connected")
        )
      )
      .limit(1);

    connectionId = ahsConn?.id ?? null;
  }

  return {
    connectionId,
    accountId,
    internalFormId: preferredForm?.internalFormId ?? null,
    internalCampaignId: preferredCampaign?.internalCampaignId ?? null,
  };
}

export interface PersistGoogleLeadWebhookInput {
  connectionId: string | null;
  accountId: string | null;
  eventId: string;
  idempotencyKey: string;
  externalLeadId: string;
  payloadJson: string;
  jobMetadataJson: string;
}

export interface PersistGoogleLeadWebhookResult {
  outcome: "created" | "promoted" | "duplicate";
  webhookEventId: string;
  syncJobId: string | null;
}

/**
 * Atomically persists a valid Google Lead Form webhook event and enqueues a pending retrieval job.
 * Promotes a previously 'ignored' event for the same eventId if retried as a live event,
 * while preventing duplicate events or jobs for active/already-queued deliveries.
 */
export async function persistGoogleLeadWebhookAndEnqueueJob(
  input: PersistGoogleLeadWebhookInput
): Promise<PersistGoogleLeadWebhookResult> {
  const now = new Date();
  const candidateEventId = crypto.randomUUID();
  const candidateJobId = crypto.randomUUID();

  return await withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [existingBefore] = await tx
        .select({
          id: adWebhookEvents.id,
          status: adWebhookEvents.status,
        })
        .from(adWebhookEvents)
        .where(
          and(
            eq(adWebhookEvents.platform, "google"),
            eq(adWebhookEvents.eventId, input.eventId)
          )
        )
        .limit(1);

      const upsertedEvents = await tx
        .insert(adWebhookEvents)
        .values({
          id: candidateEventId,
          platform: "google",
          connectionId: input.connectionId,
          accountId: input.accountId,
          eventId: input.eventId,
          externalLeadId: input.externalLeadId,
          payload: input.payloadJson,
          status: "queued",
          errorMessage: null,
          processedAt: null,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [adWebhookEvents.platform, adWebhookEvents.eventId],
          targetWhere: sql`${adWebhookEvents.eventId} IS NOT NULL`,
          set: {
            connectionId: input.connectionId,
            accountId: input.accountId,
            externalLeadId: input.externalLeadId,
            payload: input.payloadJson,
            status: "queued",
            errorMessage: null,
            processedAt: null,
          },
          setWhere: sql`${adWebhookEvents.status} = 'ignored'`,
        })
        .returning({ id: adWebhookEvents.id });

      if (upsertedEvents.length === 0) {
        const [existingActive] = existingBefore
          ? [existingBefore]
          : await tx
              .select({ id: adWebhookEvents.id })
              .from(adWebhookEvents)
              .where(
                and(
                  eq(adWebhookEvents.platform, "google"),
                  eq(adWebhookEvents.eventId, input.eventId)
                )
              )
              .limit(1);

        return {
          outcome: "duplicate",
          webhookEventId: existingActive?.id ?? candidateEventId,
          syncJobId: null,
        };
      }

      const persistedWebhookEventId = upsertedEvents[0].id;
      const outcome = existingBefore?.status === "ignored" ? "promoted" : "created";

      const insertedJobs = await tx
        .insert(adSyncJobs)
        .values({
          id: candidateJobId,
          platform: "google",
          jobType: GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
          webhookEventId: persistedWebhookEventId,
          idempotencyKey: input.idempotencyKey,
          status: "pending",
          retryCount: 0,
          metadata: input.jobMetadataJson,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: adSyncJobs.id });

      return {
        outcome: insertedJobs.length === 1 ? outcome : "duplicate",
        webhookEventId: persistedWebhookEventId,
        syncJobId: insertedJobs[0]?.id ?? null,
      };
    })
  );
}

export interface PersistIgnoredGoogleWebhookInput {
  connectionId: string | null;
  accountId: string | null;
  eventId: string;
  externalLeadId: string | null;
  payloadJson: string;
  reason: string;
}

/**
 * Persists a validly signed test or ignored Google webhook event with status 'ignored'.
 * Never overwrites an already-queued/processed event on conflict.
 */
export async function persistIgnoredGoogleWebhookEvent(
  input: PersistIgnoredGoogleWebhookInput
): Promise<{ inserted: boolean; webhookEventId: string | null }> {
  const now = new Date();
  const inserted = await withSqliteBusyRetry(() =>
    db
      .insert(adWebhookEvents)
      .values({
        id: crypto.randomUUID(),
        platform: "google",
        connectionId: input.connectionId,
        accountId: input.accountId,
        eventId: input.eventId,
        externalLeadId: input.externalLeadId,
        payload: input.payloadJson,
        status: "ignored",
        errorMessage: input.reason,
        processedAt: now,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: adWebhookEvents.id })
  );

  return {
    inserted: inserted.length === 1,
    webhookEventId: inserted[0]?.id ?? null,
  };
}

/**
 * Aggregates compact Google Lead Form webhook event and pending retrieval job metrics.
 */
export async function getGoogleWebhookStatusSummary(
  configured: boolean
): Promise<GoogleWebhookStatusSummary> {
  const [eventStats] = await db
    .select({
      total: count(),
      queued: sql<number>`sum(case when ${adWebhookEvents.status} in ('received', 'queued') then 1 else 0 end)`,
      ignored: sql<number>`sum(case when ${adWebhookEvents.status} = 'ignored' then 1 else 0 end)`,
      processed: sql<number>`sum(case when ${adWebhookEvents.status} = 'processed' then 1 else 0 end)`,
      failed: sql<number>`sum(case when ${adWebhookEvents.status} = 'failed' then 1 else 0 end)`,
      lastEventAt: max(adWebhookEvents.createdAt),
    })
    .from(adWebhookEvents)
    .where(eq(adWebhookEvents.platform, "google"));

  const [jobStats] = await db
    .select({
      pendingCount: sql<number>`sum(case when ${adSyncJobs.status} in ('pending', 'running', 'retrying') then 1 else 0 end)`,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE)
      )
    );

  const rawLastEvent = eventStats?.lastEventAt ?? null;
  const lastEventAt =
    rawLastEvent instanceof Date
      ? rawLastEvent
      : typeof rawLastEvent === "number"
        ? new Date(rawLastEvent)
        : null;

  return {
    configured,
    eventCounts: {
      queued: Number(eventStats?.queued ?? 0),
      ignored: Number(eventStats?.ignored ?? 0),
      processed: Number(eventStats?.processed ?? 0),
      failed: Number(eventStats?.failed ?? 0),
      total: Number(eventStats?.total ?? 0),
    },
    pendingJobsCount: Number(jobStats?.pendingCount ?? 0),
    lastEventAt:
      lastEventAt && !Number.isNaN(lastEventAt.getTime()) ? lastEventAt : null,
  };
}
