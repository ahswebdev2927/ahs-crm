import crypto from "crypto";
import { and, asc, count, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { db, type DbExecutor } from "@/db";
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
  leads,
} from "@/db/schema";
import { SYNC_JOB_CONFIG } from "../constants";
import {
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/google.constants";
import { normalizeGoogleCustomerId } from "../schemas/google-discovery.schema";
import {
  googleLeadRetrievalJobMetadataSchema,
  type GoogleIncomingLeadsQuery,
} from "../schemas/google-lead.schema";
import { googleConnectionMetadataSchema } from "../schemas/google-oauth.schema";
import type { NormalizedLead } from "../types";
import { computeMetaRetryBackoffMs } from "../utils/meta-backoff";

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

function parseJobMetadata(rawMetadata: string | null): {
  nextRetryAt: number | null;
  connectionId: string | null;
} {
  if (!rawMetadata) return { nextRetryAt: null, connectionId: null };
  try {
    const parsed = googleLeadRetrievalJobMetadataSchema.safeParse(
      JSON.parse(rawMetadata)
    );
    if (!parsed.success) return { nextRetryAt: null, connectionId: null };
    return {
      nextRetryAt: parsed.data.nextRetryAt ?? null,
      connectionId: parsed.data.connectionId ?? null,
    };
  } catch {
    return { nextRetryAt: null, connectionId: null };
  }
}

function mergeJobMetadata(
  rawMetadata: string | null,
  patch: Record<string, unknown>
): string {
  let base: Record<string, unknown> = {};
  if (rawMetadata) {
    try {
      const parsed = JSON.parse(rawMetadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      base = {};
    }
  }
  return JSON.stringify({ ...base, ...patch });
}

function extractMccCustomerIdFromConnectionMetadata(
  rawMetadata: string | null
): string | null {
  if (!rawMetadata) return null;
  try {
    const parsed = googleConnectionMetadataSchema.safeParse(
      JSON.parse(rawMetadata)
    );
    if (!parsed.success || !parsed.data.mccCustomerId) return null;
    return normalizeGoogleCustomerId(parsed.data.mccCustomerId);
  } catch {
    return null;
  }
}

export interface ClaimedGoogleLeadRetrievalJob {
  id: string;
  webhookEventId: string | null;
  idempotencyKey: string | null;
  retryCount: number;
  metadata: string | null;
  recoveredStaleLock: boolean;
}

export type ClaimGoogleLeadJobResult =
  | { status: "claimed"; job: ClaimedGoogleLeadRetrievalJob }
  | { status: "locked" }
  | { status: "empty" };

/**
 * Atomically claims the next pending or due retrying `google_lead_retrieval` job,
 * enforcing a single-running-job lock and recovering expired leases.
 */
export async function claimNextPendingGoogleLeadRetrievalJob(input: {
  lockOwnerId: string;
  leaseTtlMs: number;
  nowMs?: number;
  excludeConnectionIds?: string[];
}): Promise<ClaimGoogleLeadJobResult> {
  const nowMs = input.nowMs ?? Date.now();
  const now = new Date(nowMs);
  const leaseExpiresAt = new Date(nowMs + input.leaseTtlMs);

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [runningJob] = await tx
        .select({
          id: adSyncJobs.id,
          webhookEventId: adSyncJobs.webhookEventId,
          retryCount: adSyncJobs.retryCount,
          leaseExpiresAt: adSyncJobs.leaseExpiresAt,
          startedAt: adSyncJobs.startedAt,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE),
            eq(adSyncJobs.status, "running")
          )
        )
        .limit(1);

      let recoveredStaleLock = false;

      if (runningJob) {
        const leaseMs = runningJob.leaseExpiresAt?.getTime() ?? 0;
        const startedMs = runningJob.startedAt?.getTime() ?? 0;
        const effectiveExpiry =
          leaseMs > 0 ? leaseMs : startedMs + input.leaseTtlMs;

        if (effectiveExpiry > nowMs) {
          return { status: "locked" };
        }

        const nextRetryCount = runningJob.retryCount + 1;
        const canRetry = nextRetryCount <= SYNC_JOB_CONFIG.MAX_RETRIES;

        await tx
          .update(adSyncJobs)
          .set({
            status: canRetry ? "retrying" : "failed",
            retryCount: nextRetryCount,
            lockOwnerId: null,
            leaseExpiresAt: null,
            errorMessage:
              "Google lead retrieval worker lease expired and was recovered.",
            metadata: mergeJobMetadata(runningJob.metadata, {
              nextRetryAt: canRetry ? nowMs : null,
              lastErrorCode: "GOOGLE_RETRIEVAL_LEASE_EXPIRED",
            }),
            completedAt: canRetry ? null : now,
            updatedAt: now,
          })
          .where(eq(adSyncJobs.id, runningJob.id));

        if (!canRetry && runningJob.webhookEventId) {
          await tx
            .update(adWebhookEvents)
            .set({
              status: "failed",
              errorMessage:
                "Google lead retrieval worker lease expired after max retries.",
              processedAt: now,
            })
            .where(eq(adWebhookEvents.id, runningJob.webhookEventId));
        }

        recoveredStaleLock = true;
      }

      const candidates = await tx
        .select({
          id: adSyncJobs.id,
          webhookEventId: adSyncJobs.webhookEventId,
          idempotencyKey: adSyncJobs.idempotencyKey,
          status: adSyncJobs.status,
          retryCount: adSyncJobs.retryCount,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE),
            inArray(adSyncJobs.status, ["pending", "retrying"])
          )
        )
        .orderBy(asc(adSyncJobs.createdAt))
        .limit(25);

      const excluded = new Set(input.excludeConnectionIds ?? []);
      const nextCandidate = candidates.find((row) => {
        const meta = parseJobMetadata(row.metadata);
        if (meta.connectionId && excluded.has(meta.connectionId)) return false;
        if (row.status === "retrying") {
          if (meta.nextRetryAt !== null && meta.nextRetryAt > nowMs) return false;
        }
        return true;
      });

      if (!nextCandidate) {
        return { status: "empty" };
      }

      const updated = await tx
        .update(adSyncJobs)
        .set({
          status: "running",
          lockOwnerId: input.lockOwnerId,
          leaseExpiresAt,
          startedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(adSyncJobs.id, nextCandidate.id),
            inArray(adSyncJobs.status, ["pending", "retrying"])
          )
        )
        .returning({ id: adSyncJobs.id });

      if (updated.length === 0) {
        return { status: "locked" };
      }

      return {
        status: "claimed",
        job: {
          id: nextCandidate.id,
          webhookEventId: nextCandidate.webhookEventId,
          idempotencyKey: nextCandidate.idempotencyKey,
          retryCount: nextCandidate.retryCount,
          metadata: nextCandidate.metadata,
          recoveredStaleLock,
        },
      };
    })
  );
}

/**
 * Extends the worker lease on a fenced running `google_lead_retrieval` job.
 */
export async function renewGoogleLeadRetrievalJobLease(
  jobId: string,
  lockOwnerId: string,
  leaseTtlMs: number
): Promise<boolean> {
  const nowMs = Date.now();
  const updated = await db
    .update(adSyncJobs)
    .set({
      leaseExpiresAt: new Date(nowMs + leaseTtlMs),
      updatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(adSyncJobs.id, jobId),
        eq(adSyncJobs.lockOwnerId, lockOwnerId),
        eq(adSyncJobs.status, "running")
      )
    )
    .returning({ id: adSyncJobs.id });

  return updated.length === 1;
}

export interface GoogleRetrievalTarget {
  connectionId: string;
  ownershipType: "ahs" | "client";
  customerId: string | null;
  connectionStatus: string;
  mccCustomerId: string | null;
  accountId: string;
  externalAccountId: string;
  accountStatus: string;
}

/**
 * Resolves the child Google Ads account and parent connection for lead retrieval.
 * Re-checks synced `ad_lead_forms` and `ad_campaigns` when `accountId` was null at webhook time.
 */
export async function resolveGoogleRetrievalTarget(input: {
  accountId?: string | null;
  formExternalId?: string | null;
  campaignExternalId?: string | null;
}): Promise<GoogleRetrievalTarget | null> {
  let targetAccountId = input.accountId?.trim() || null;

  if (!targetAccountId && input.formExternalId) {
    const [formRow] = await db
      .select({ accountId: adLeadForms.accountId })
      .from(adLeadForms)
      .where(
        and(
          eq(adLeadForms.platform, "google"),
          eq(adLeadForms.externalFormId, input.formExternalId)
        )
      )
      .orderBy(desc(adLeadForms.updatedAt))
      .limit(1);

    targetAccountId = formRow?.accountId ?? null;
  }

  if (!targetAccountId && input.campaignExternalId) {
    const [campaignRow] = await db
      .select({ accountId: adCampaigns.accountId })
      .from(adCampaigns)
      .where(
        and(
          eq(adCampaigns.platform, "google"),
          eq(adCampaigns.externalCampaignId, input.campaignExternalId)
        )
      )
      .orderBy(desc(adCampaigns.updatedAt))
      .limit(1);

    targetAccountId = campaignRow?.accountId ?? null;
  }

  if (!targetAccountId) {
    return null;
  }

  const normalizedExternal = normalizeGoogleCustomerId(targetAccountId);
  const accountMatch = normalizedExternal
    ? or(
        eq(adPlatformAccounts.id, targetAccountId),
        eq(adPlatformAccounts.externalAccountId, normalizedExternal)
      )
    : eq(adPlatformAccounts.id, targetAccountId);

  const [row] = await db
    .select({
      accountId: adPlatformAccounts.id,
      externalAccountId: adPlatformAccounts.externalAccountId,
      accountStatus: adPlatformAccounts.status,
      connectionId: adPlatformConnections.id,
      ownershipType: adPlatformConnections.ownershipType,
      customerId: adPlatformConnections.customerId,
      connectionStatus: adPlatformConnections.status,
      connectionMetadata: adPlatformConnections.metadata,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(and(eq(adPlatformAccounts.platform, "google"), accountMatch))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    connectionId: row.connectionId,
    ownershipType: row.ownershipType,
    customerId: row.customerId,
    connectionStatus: row.connectionStatus,
    mccCustomerId: extractMccCustomerIdFromConnectionMetadata(
      row.connectionMetadata
    ),
    accountId: row.accountId,
    externalAccountId: row.externalAccountId,
    accountStatus: row.accountStatus,
  };
}

export interface LocalGoogleLeadHierarchy {
  internalFormId: string | null;
  formName: string | null;
  internalCampaignId: string | null;
  campaignName: string | null;
  adGroupName: string | null;
  adName: string | null;
}

/**
 * Looks up synced Google hierarchy names and internal IDs for enrichment.
 */
export async function resolveLocalGoogleLeadHierarchy(input: {
  accountId?: string | null;
  formExternalId?: string | null;
  campaignExternalId?: string | null;
  adGroupExternalId?: string | null;
  adExternalId?: string | null;
}): Promise<LocalGoogleLeadHierarchy> {
  const [formRow, campaignRow, adGroupRow, adRow] = await Promise.all([
    input.formExternalId
      ? db
          .select({ id: adLeadForms.id, name: adLeadForms.name })
          .from(adLeadForms)
          .where(
            and(
              eq(adLeadForms.platform, "google"),
              eq(adLeadForms.externalFormId, input.formExternalId),
              input.accountId ? eq(adLeadForms.accountId, input.accountId) : sql`1=1`
            )
          )
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    input.campaignExternalId
      ? db
          .select({ id: adCampaigns.id, name: adCampaigns.name })
          .from(adCampaigns)
          .where(
            and(
              eq(adCampaigns.platform, "google"),
              eq(adCampaigns.externalCampaignId, input.campaignExternalId),
              input.accountId ? eq(adCampaigns.accountId, input.accountId) : sql`1=1`
            )
          )
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    input.adGroupExternalId
      ? db
          .select({ name: adAdGroups.name })
          .from(adAdGroups)
          .where(eq(adAdGroups.externalAdGroupId, input.adGroupExternalId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    input.adExternalId
      ? db
          .select({ name: adAds.name })
          .from(adAds)
          .where(eq(adAds.externalAdId, input.adExternalId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);

  return {
    internalFormId: formRow?.id ?? null,
    formName: formRow?.name ?? null,
    internalCampaignId: campaignRow?.id ?? null,
    campaignName: campaignRow?.name ?? null,
    adGroupName: adGroupRow?.name ?? null,
    adName: adRow?.name ?? null,
  };
}

/**
 * Retrieves the sanitized persisted webhook payload from `ad_webhook_events` for unmapped fallback.
 */
export async function findSanitizedGoogleWebhookPayloadByEventId(
  webhookEventId: string
): Promise<string | null> {
  const [row] = await db
    .select({ payload: adWebhookEvents.payload })
    .from(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.id, webhookEventId),
        eq(adWebhookEvents.platform, "google")
      )
    )
    .limit(1);

  return row?.payload ?? null;
}

async function enqueueGoogleLeadProcessingJob(
  input: {
    incomingLeadId: string;
    connectionId: string | null;
    accountId: string | null;
    internalCampaignId: string | null;
    internalFormId: string | null;
    externalLeadId: string;
  },
  executor: DbExecutor
): Promise<void> {
  const now = new Date();
  await executor
    .insert(adSyncJobs)
    .values({
      id: crypto.randomUUID(),
      platform: "google",
      jobType: GOOGLE_LEAD_PROCESSING_JOB_TYPE,
      idempotencyKey: `google:lead_processing:${input.incomingLeadId}`,
      status: "pending",
      retryCount: 0,
      metadata: JSON.stringify({
        incomingLeadId: input.incomingLeadId,
        externalLeadId: input.externalLeadId,
        connectionId: input.connectionId,
        accountId: input.accountId,
        internalCampaignId: input.internalCampaignId,
        internalFormId: input.internalFormId,
      }),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

/**
 * Stages a single retrieved Google lead into `ad_incoming_leads` (idempotent on externalLeadId)
 * and enqueues a `google_lead_processing` job.
 */
export async function upsertGoogleIncomingLead(input: {
  connectionId: string | null;
  accountId: string | null;
  campaignId: string | null;
  formId: string | null;
  externalLeadId: string;
  rawPayloadJson: string;
  normalizedPayload: NormalizedLead;
}): Promise<{ incomingLeadId: string; created: boolean }> {
  const now = new Date();
  const candidateId = crypto.randomUUID();
  const normalizedJson = JSON.stringify(input.normalizedPayload);

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: adIncomingLeads.id,
          status: adIncomingLeads.status,
        })
        .from(adIncomingLeads)
        .where(
          and(
            eq(adIncomingLeads.platform, "google"),
            eq(adIncomingLeads.externalLeadId, input.externalLeadId)
          )
        )
        .limit(1);

      if (existing) {
        if (existing.status === "pending" || existing.status === "failed") {
          await tx
            .update(adIncomingLeads)
            .set({
              connectionId: input.connectionId,
              accountId: input.accountId,
              campaignId: input.campaignId,
              formId: input.formId,
              rawPayload: input.rawPayloadJson,
              normalizedPayload: normalizedJson,
              status: "pending",
              errorMessage: null,
            })
            .where(eq(adIncomingLeads.id, existing.id));

          await enqueueGoogleLeadProcessingJob(
            {
              incomingLeadId: existing.id,
              connectionId: input.connectionId,
              accountId: input.accountId,
              internalCampaignId: input.campaignId,
              internalFormId: input.formId,
              externalLeadId: input.externalLeadId,
            },
            tx
          );
        }
        return { incomingLeadId: existing.id, created: false };
      }

      const [inserted] = await tx
        .insert(adIncomingLeads)
        .values({
          id: candidateId,
          platform: "google",
          connectionId: input.connectionId,
          accountId: input.accountId,
          campaignId: input.campaignId,
          formId: input.formId,
          externalLeadId: input.externalLeadId,
          rawPayload: input.rawPayloadJson,
          normalizedPayload: normalizedJson,
          status: "pending",
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [adIncomingLeads.platform, adIncomingLeads.externalLeadId],
          targetWhere: sql`${adIncomingLeads.externalLeadId} IS NOT NULL`,
          set: {
            connectionId: input.connectionId,
            accountId: input.accountId,
            campaignId: input.campaignId,
            formId: input.formId,
            rawPayload: input.rawPayloadJson,
            normalizedPayload: normalizedJson,
            status: "pending",
            errorMessage: null,
          },
          setWhere: sql`${adIncomingLeads.status} IN ('pending', 'failed')`,
        })
        .returning({ id: adIncomingLeads.id });

      const resolvedId = inserted?.id ?? candidateId;
      await enqueueGoogleLeadProcessingJob(
        {
          incomingLeadId: resolvedId,
          connectionId: input.connectionId,
          accountId: input.accountId,
          internalCampaignId: input.campaignId,
          internalFormId: input.formId,
          externalLeadId: input.externalLeadId,
        },
        tx
      );

      return { incomingLeadId: resolvedId, created: Boolean(inserted) };
    })
  );
}

/**
 * Atomically stages the retrieved Google lead in `ad_incoming_leads`, finalizes the fenced
 * `ad_sync_jobs` row, marks `ad_webhook_events` as processed, and enqueues `google_lead_processing`.
 */
export async function persistRetrievedGoogleLeadAndFinalizeJob(input: {
  jobId: string;
  lockOwnerId: string;
  webhookEventId: string | null;
  currentMetadata: string | null;
  retrievalSource: "google_ads_api" | "webhook_fallback";
  connectionId: string | null;
  accountId: string | null;
  campaignId: string | null;
  formId: string | null;
  externalLeadId: string;
  rawPayloadJson: string;
  normalizedPayload: NormalizedLead;
}): Promise<{ incomingLeadId: string; finalized: boolean }> {
  const now = new Date();
  const candidateLeadId = crypto.randomUUID();
  const normalizedJson = JSON.stringify(input.normalizedPayload);

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      let incomingLeadId: string | null = null;

      const [existingLead] = await tx
        .select({
          id: adIncomingLeads.id,
          status: adIncomingLeads.status,
        })
        .from(adIncomingLeads)
        .where(
          and(
            eq(adIncomingLeads.platform, "google"),
            eq(adIncomingLeads.externalLeadId, input.externalLeadId)
          )
        )
        .limit(1);

      if (existingLead) {
        incomingLeadId = existingLead.id;
        if (existingLead.status === "pending" || existingLead.status === "failed") {
          await tx
            .update(adIncomingLeads)
            .set({
              connectionId: input.connectionId,
              accountId: input.accountId,
              campaignId: input.campaignId,
              formId: input.formId,
              rawPayload: input.rawPayloadJson,
              normalizedPayload: normalizedJson,
              status: "pending",
              errorMessage: null,
            })
            .where(eq(adIncomingLeads.id, existingLead.id));
        }
      } else {
        const [inserted] = await tx
          .insert(adIncomingLeads)
          .values({
            id: candidateLeadId,
            platform: "google",
            connectionId: input.connectionId,
            accountId: input.accountId,
            campaignId: input.campaignId,
            formId: input.formId,
            externalLeadId: input.externalLeadId,
            rawPayload: input.rawPayloadJson,
            normalizedPayload: normalizedJson,
            status: "pending",
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [adIncomingLeads.platform, adIncomingLeads.externalLeadId],
            targetWhere: sql`${adIncomingLeads.externalLeadId} IS NOT NULL`,
            set: {
              connectionId: input.connectionId,
              accountId: input.accountId,
              campaignId: input.campaignId,
              formId: input.formId,
              rawPayload: input.rawPayloadJson,
              normalizedPayload: normalizedJson,
              status: "pending",
              errorMessage: null,
            },
            setWhere: sql`${adIncomingLeads.status} IN ('pending', 'failed')`,
          })
          .returning({ id: adIncomingLeads.id });

        incomingLeadId = inserted?.id ?? candidateLeadId;
      }

      const updatedJobs = await tx
        .update(adSyncJobs)
        .set({
          status: "completed",
          lockOwnerId: null,
          leaseExpiresAt: null,
          errorMessage: null,
          metadata: mergeJobMetadata(input.currentMetadata, {
            connectionId: input.connectionId,
            accountId: input.accountId,
            incomingLeadId,
            retrievalSource: input.retrievalSource,
            nextRetryAt: null,
            lastErrorCode: null,
          }),
          completedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(adSyncJobs.id, input.jobId),
            eq(adSyncJobs.lockOwnerId, input.lockOwnerId),
            eq(adSyncJobs.status, "running")
          )
        )
        .returning({ id: adSyncJobs.id });

      const finalized = updatedJobs.length === 1;
      if (!finalized) {
        return { incomingLeadId, finalized: false };
      }

      if (
        incomingLeadId &&
        (!existingLead ||
          existingLead.status === "pending" ||
          existingLead.status === "failed")
      ) {
        await enqueueGoogleLeadProcessingJob(
          {
            incomingLeadId,
            connectionId: input.connectionId,
            accountId: input.accountId,
            internalCampaignId: input.campaignId,
            internalFormId: input.formId,
            externalLeadId: input.externalLeadId,
          },
          tx
        );
      }

      if (input.webhookEventId) {
        await tx
          .update(adWebhookEvents)
          .set({
            status: "processed",
            errorMessage: null,
            processedAt: now,
          })
          .where(eq(adWebhookEvents.id, input.webhookEventId));
      }

      const hasMissingMetadata = !input.formId || !input.campaignId;
      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: input.jobId,
        level: hasMissingMetadata ? "warn" : "info",
        message: hasMissingMetadata
          ? `Retrieved and staged Google lead payload (${input.retrievalSource}) with missing local campaign or form metadata.`
          : `Retrieved and staged Google lead payload (${input.retrievalSource}).`,
        context: JSON.stringify({
          incomingLeadId,
          retrievalSource: input.retrievalSource,
          hasFormId: Boolean(input.formId),
          hasCampaignId: Boolean(input.campaignId),
          missingMetadata: hasMissingMetadata,
        }),
        createdAt: now,
      });

      return { incomingLeadId, finalized: true };
    })
  );
}

/**
 * Transitions a fenced running `google_lead_retrieval` job to `retrying` or permanent `failed`.
 */
export async function scheduleGoogleLeadRetrievalRetryOrFail(input: {
  jobId: string;
  lockOwnerId: string;
  webhookEventId: string | null;
  currentMetadata: string | null;
  currentRetryCount: number;
  retryable: boolean;
  errorCode: string;
  errorMessage: string;
  isRateLimited?: boolean;
  retryAfterMs?: number | null;
}): Promise<{
  outcome: "retrying" | "failed" | "lost_lock";
  nextRetryCount: number;
  backoffMs: number;
}> {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const nextRetryCount = input.currentRetryCount + 1;
  const shouldRetry =
    input.retryable && nextRetryCount <= SYNC_JOB_CONFIG.MAX_RETRIES;
  const backoffMs = shouldRetry
    ? computeMetaRetryBackoffMs({
        retryCount: input.currentRetryCount,
        isRateLimited: input.isRateLimited,
        retryAfterMs: input.retryAfterMs,
      })
    : 0;
  const nextRetryAt = shouldRetry ? nowMs + backoffMs : null;

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const updated = await tx
        .update(adSyncJobs)
        .set({
          status: shouldRetry ? "retrying" : "failed",
          retryCount: nextRetryCount,
          lockOwnerId: null,
          leaseExpiresAt: null,
          errorMessage: input.errorMessage,
          metadata: mergeJobMetadata(input.currentMetadata, {
            nextRetryAt,
            lastErrorCode: input.errorCode,
          }),
          completedAt: shouldRetry ? null : now,
          updatedAt: now,
        })
        .where(
          and(
            eq(adSyncJobs.id, input.jobId),
            eq(adSyncJobs.lockOwnerId, input.lockOwnerId),
            eq(adSyncJobs.status, "running")
          )
        )
        .returning({ id: adSyncJobs.id });

      if (updated.length === 0) {
        return { outcome: "lost_lock", nextRetryCount, backoffMs };
      }

      if (!shouldRetry && input.webhookEventId) {
        await tx
          .update(adWebhookEvents)
          .set({
            status: "failed",
            errorMessage: input.errorMessage,
            processedAt: now,
          })
          .where(eq(adWebhookEvents.id, input.webhookEventId));
      }

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: input.jobId,
        level: shouldRetry ? "warn" : "error",
        message: shouldRetry
          ? "Transient failure retrieving Google lead; scheduled retry."
          : "Permanent failure retrieving Google lead.",
        context: JSON.stringify({
          errorCode: input.errorCode,
          retryCount: nextRetryCount,
          nextRetryAt,
        }),
        createdAt: now,
      });

      return {
        outcome: shouldRetry ? "retrying" : "failed",
        nextRetryCount,
        backoffMs,
      };
    })
  );
}

/**
 * Returns paginated staged Google incoming leads without exposing `rawPayload` in list projections.
 */
export async function listGoogleIncomingLeads(query: GoogleIncomingLeadsQuery) {
  const conditions = [eq(adIncomingLeads.platform, "google")];
  if (query.status) {
    conditions.push(eq(adIncomingLeads.status, query.status));
  }
  if (query.search) {
    const pattern = `%${query.search}%`;
    const searchCond = or(
      like(adIncomingLeads.externalLeadId, pattern),
      like(adIncomingLeads.normalizedPayload, pattern)
    );
    if (searchCond) {
      conditions.push(searchCond);
    }
  }

  const whereClause = and(...conditions);
  const offset = (query.page - 1) * query.limit;

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: adIncomingLeads.id,
        platform: adIncomingLeads.platform,
        connectionId: adIncomingLeads.connectionId,
        accountId: adIncomingLeads.accountId,
        campaignId: adIncomingLeads.campaignId,
        campaignName: adCampaigns.name,
        formId: adIncomingLeads.formId,
        externalLeadId: adIncomingLeads.externalLeadId,
        normalizedPayload: adIncomingLeads.normalizedPayload,
        status: adIncomingLeads.status,
        crmLeadId: adIncomingLeads.crmLeadId,
        crmLeadName: leads.name,
        duplicateOfLeadId: adIncomingLeads.duplicateOfLeadId,
        errorMessage: adIncomingLeads.errorMessage,
        processedAt: adIncomingLeads.processedAt,
        createdAt: adIncomingLeads.createdAt,
      })
      .from(adIncomingLeads)
      .leftJoin(adCampaigns, eq(adIncomingLeads.campaignId, adCampaigns.id))
      .leftJoin(leads, eq(adIncomingLeads.crmLeadId, leads.id))
      .where(whereClause)
      .orderBy(desc(adIncomingLeads.createdAt))
      .limit(query.limit)
      .offset(offset),
    db
      .select({ total: count() })
      .from(adIncomingLeads)
      .where(whereClause),
  ]);

  return {
    items: rows.map((row) => {
      let normalized: NormalizedLead | null = null;
      if (row.normalizedPayload) {
        try {
          normalized = JSON.parse(row.normalizedPayload) as NormalizedLead;
        } catch {
          normalized = null;
        }
      }
      return {
        id: row.id,
        platform: row.platform,
        connectionId: row.connectionId,
        accountId: row.accountId,
        campaignId: row.campaignId,
        campaignName: row.campaignName ?? normalized?.campaignName ?? null,
        formId: row.formId,
        externalLeadId: row.externalLeadId,
        normalizedLead: normalized,
        status: row.status,
        crmLeadId: row.crmLeadId,
        crmLeadName: row.crmLeadName ?? null,
        duplicateOfLeadId: row.duplicateOfLeadId,
        errorMessage: row.errorMessage,
        processedAt: row.processedAt,
        createdAt: row.createdAt,
      };
    }),
    pagination: {
      page: query.page,
      limit: query.limit,
      total: Number(total ?? 0),
    },
  };
}
