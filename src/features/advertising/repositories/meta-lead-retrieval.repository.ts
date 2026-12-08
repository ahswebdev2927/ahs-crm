import crypto from "crypto";
import { and, asc, count, desc, eq, inArray, like, or, sql } from "drizzle-orm";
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
  leads,
} from "@/db/schema";
import { enqueueMetaLeadProcessingJob } from "./meta-lead-processing.repository";
import { SYNC_JOB_CONFIG } from "../constants";
import { META_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/meta.constants";
import { computeMetaRetryBackoffMs } from "../utils/meta-backoff";
import {
  metaLeadRetrievalJobMetadataSchema,
  type MetaIncomingLeadsQuery,
} from "../schemas/meta-lead.schema";
import type { NormalizedLead } from "../types";

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  if (code === "SQLITE_BUSY" || msg.includes("SQLITE_BUSY") || msg.includes("database is locked")) {
    return true;
  }
  return err.cause ? isSqliteBusyError(err.cause) : false;
}

async function withSqliteBusyRetry<T>(fn: () => Promise<T>, maxAttempts = 6): Promise<T> {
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

export interface ClaimedMetaLeadRetrievalJob {
  id: string;
  webhookEventId: string | null;
  idempotencyKey: string | null;
  retryCount: number;
  metadata: string | null;
  recoveredStaleLock: boolean;
}

export type ClaimMetaLeadJobResult =
  | { status: "claimed"; job: ClaimedMetaLeadRetrievalJob }
  | { status: "locked" }
  | { status: "empty" };

function parseJobNextRetryAt(rawMetadata: string | null): number | null {
  if (!rawMetadata) return null;
  try {
    const parsed = metaLeadRetrievalJobMetadataSchema.safeParse(JSON.parse(rawMetadata));
    if (!parsed.success) return null;
    return parsed.data.nextRetryAt ?? null;
  } catch {
    return null;
  }
}

function mergeJobMetadata(rawMetadata: string | null, patch: Record<string, unknown>): string {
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

/**
 * Atomically claims the next pending or due retrying `meta_lead_retrieval` job,
 * enforcing the single-running-job lock and recovering expired leases.
 */
export async function claimNextPendingMetaLeadRetrievalJob(input: {
  lockOwnerId: string;
  leaseTtlMs: number;
  nowMs?: number;
  excludeConnectionIds?: string[];
}): Promise<ClaimMetaLeadJobResult> {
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
            eq(adSyncJobs.platform, "meta"),
            eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE),
            eq(adSyncJobs.status, "running")
          )
        )
        .limit(1);

      let recoveredStaleLock = false;

      if (runningJob) {
        const leaseMs = runningJob.leaseExpiresAt?.getTime() ?? 0;
        const startedMs = runningJob.startedAt?.getTime() ?? 0;
        const effectiveExpiry = leaseMs > 0 ? leaseMs : startedMs + input.leaseTtlMs;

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
            errorMessage: "Lead retrieval worker lease expired and was recovered.",
            metadata: mergeJobMetadata(runningJob.metadata, {
              nextRetryAt: canRetry ? nowMs : null,
              lastErrorCode: "META_JOB_LEASE_EXPIRED",
            }),
            completedAt: canRetry ? null : now,
            updatedAt: now,
          })
          .where(and(eq(adSyncJobs.id, runningJob.id), eq(adSyncJobs.status, "running")));

        if (!canRetry && runningJob.webhookEventId) {
          await tx
            .update(adWebhookEvents)
            .set({
              status: "failed",
              errorMessage: "Lead retrieval worker lease expired after maximum retries.",
              processedAt: now,
            })
            .where(eq(adWebhookEvents.id, runningJob.webhookEventId));
        }

        await tx.insert(adSyncLogs).values({
          id: crypto.randomUUID(),
          syncJobId: runningJob.id,
          level: "warn",
          message: canRetry
            ? "Expired lead retrieval job lease recovered and scheduled for retry."
            : "Expired lead retrieval job lease recovered and marked failed (max retries reached).",
          context: JSON.stringify({ retryCount: nextRetryCount }),
          createdAt: now,
        });

        recoveredStaleLock = true;
      }

      const candidates = await tx
        .select({
          id: adSyncJobs.id,
          webhookEventId: adSyncJobs.webhookEventId,
          idempotencyKey: adSyncJobs.idempotencyKey,
          retryCount: adSyncJobs.retryCount,
          metadata: adSyncJobs.metadata,
          startedAt: adSyncJobs.startedAt,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "meta"),
            eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE),
            inArray(adSyncJobs.status, ["pending", "retrying"])
          )
        )
        .orderBy(asc(adSyncJobs.createdAt))
        .limit(25);

      const excludedConnections = new Set(input.excludeConnectionIds ?? []);
      const metaConns = await tx
        .select({
          id: adPlatformConnections.id,
          metadata: adPlatformConnections.metadata,
        })
        .from(adPlatformConnections)
        .where(eq(adPlatformConnections.platform, "meta"));

      for (const conn of metaConns) {
        if (!conn.metadata) continue;
        try {
          const parsed = JSON.parse(conn.metadata) as { rateLimitedUntil?: unknown };
          if (typeof parsed.rateLimitedUntil === "number" && parsed.rateLimitedUntil > nowMs) {
            excludedConnections.add(conn.id);
          }
        } catch {
          // Ignore malformed connection metadata
        }
      }

      const dueJob = candidates.find((candidate) => {
        if (excludedConnections.size > 0 && candidate.metadata) {
          try {
            const parsed = JSON.parse(candidate.metadata) as { connectionId?: unknown };
            if (typeof parsed.connectionId === "string" && excludedConnections.has(parsed.connectionId)) {
              return false;
            }
          } catch {
            // Fall through to normal claim if metadata is malformed
          }
        }
        const nextRetryAt = parseJobNextRetryAt(candidate.metadata);
        return nextRetryAt === null || nextRetryAt <= nowMs;
      });

      if (!dueJob) {
        return { status: "empty" };
      }

      const claimed = await tx
        .update(adSyncJobs)
        .set({
          status: "running",
          lockOwnerId: input.lockOwnerId,
          heartbeatAt: now,
          leaseExpiresAt,
          startedAt: dueJob.startedAt ?? now,
          updatedAt: now,
        })
        .where(
          and(
            eq(adSyncJobs.id, dueJob.id),
            inArray(adSyncJobs.status, ["pending", "retrying"])
          )
        )
        .returning({
          id: adSyncJobs.id,
          webhookEventId: adSyncJobs.webhookEventId,
          idempotencyKey: adSyncJobs.idempotencyKey,
          retryCount: adSyncJobs.retryCount,
          metadata: adSyncJobs.metadata,
        });

      if (claimed.length === 0) {
        return { status: "locked" };
      }

      return {
        status: "claimed",
        job: {
          ...claimed[0],
          recoveredStaleLock,
        },
      };
    })
  );
}

export async function renewMetaLeadRetrievalJobLease(
  jobId: string,
  lockOwnerId: string,
  leaseTtlMs: number
): Promise<boolean> {
  const nowMs = Date.now();
  const updated = await withSqliteBusyRetry(() =>
    db
      .update(adSyncJobs)
      .set({
        heartbeatAt: new Date(nowMs),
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
      .returning({ id: adSyncJobs.id })
  );

  return updated.length === 1;
}

export interface MetaPageTokenLookupRecord {
  id: string;
  connectionId: string;
  connectionStatus: "connected" | "disconnected" | "expired" | "error";
  externalAccountId: string;
  name: string;
  status: string;
  accessToken: string | null;
}

export async function findMetaPageForLeadRetrieval(params: {
  accountId?: string;
  pageExternalId?: string;
}): Promise<MetaPageTokenLookupRecord | null> {
  const whereClause = params.accountId
    ? and(
        eq(adPlatformAccounts.id, params.accountId),
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.assetType, "page")
      )
    : params.pageExternalId
      ? and(
          eq(adPlatformAccounts.externalAccountId, params.pageExternalId),
          eq(adPlatformAccounts.platform, "meta"),
          eq(adPlatformAccounts.assetType, "page"),
          eq(adPlatformAccounts.status, "connected")
        )
      : null;

  if (!whereClause) return null;

  const [row] = await db
    .select({
      id: adPlatformAccounts.id,
      connectionId: adPlatformAccounts.connectionId,
      connectionStatus: adPlatformConnections.status,
      externalAccountId: adPlatformAccounts.externalAccountId,
      name: adPlatformAccounts.name,
      status: adPlatformAccounts.status,
      accessToken: adPlatformAccounts.accessToken,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(whereClause)
    .limit(1);

  return row ?? null;
}

export interface ResolvedLocalMetaLeadHierarchy {
  internalFormId: string | null;
  formName: string | null;
  internalCampaignId: string | null;
  externalCampaignId: string | null;
  campaignName: string | null;
  externalAdGroupId: string | null;
  adGroupName: string | null;
  adName: string | null;
}

/**
 * Enriches missing Meta lead hierarchy metadata from locally synced Phase 2.4 tables.
 * Never throws if local records are absent (partial metadata resilience).
 */
export async function resolveLocalMetaLeadHierarchy(params: {
  accountId: string;
  externalFormId?: string | null;
  externalAdId?: string | null;
}): Promise<ResolvedLocalMetaLeadHierarchy> {
  let internalFormId: string | null = null;
  let formName: string | null = null;
  let internalCampaignId: string | null = null;
  let externalCampaignId: string | null = null;
  let campaignName: string | null = null;
  let externalAdGroupId: string | null = null;
  let adGroupName: string | null = null;
  let adName: string | null = null;

  if (params.externalFormId) {
    const [formRow] = await db
      .select({
        id: adLeadForms.id,
        name: adLeadForms.name,
      })
      .from(adLeadForms)
      .where(
        and(
          eq(adLeadForms.accountId, params.accountId),
          eq(adLeadForms.platform, "meta"),
          eq(adLeadForms.externalFormId, params.externalFormId)
        )
      )
      .limit(1);

    if (formRow) {
      internalFormId = formRow.id;
      formName = formRow.name;
    }
  }

  if (params.externalAdId) {
    const [adRow] = await db
      .select({
        adName: adAds.name,
        adLeadFormId: adAds.leadFormId,
        externalAdGroupId: adAdGroups.externalAdGroupId,
        adGroupName: adAdGroups.name,
        internalCampaignId: adCampaigns.id,
        externalCampaignId: adCampaigns.externalCampaignId,
        campaignName: adCampaigns.name,
      })
      .from(adAds)
      .innerJoin(adAdGroups, eq(adAds.adGroupId, adAdGroups.id))
      .innerJoin(adCampaigns, eq(adAdGroups.campaignId, adCampaigns.id))
      .where(
        and(
          eq(adCampaigns.platform, "meta"),
          eq(adAds.externalAdId, params.externalAdId)
        )
      )
      .limit(1);

    if (adRow) {
      adName = adRow.adName;
      externalAdGroupId = adRow.externalAdGroupId;
      adGroupName = adRow.adGroupName;
      internalCampaignId = adRow.internalCampaignId;
      externalCampaignId = adRow.externalCampaignId;
      campaignName = adRow.campaignName;
      if (!internalFormId && adRow.adLeadFormId) {
        internalFormId = adRow.adLeadFormId;
      }
    }
  }

  return {
    internalFormId,
    formName,
    internalCampaignId,
    externalCampaignId,
    campaignName,
    externalAdGroupId,
    adGroupName,
    adName,
  };
}

export async function upsertMetaIncomingLead(input: {
  connectionId: string;
  accountId: string;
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
            eq(adIncomingLeads.platform, "meta"),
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
          await enqueueMetaLeadProcessingJob(
            {
              incomingLeadId: existing.id,
              connectionId: input.connectionId,
              accountId: input.accountId,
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
          platform: "meta",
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

      if (inserted) {
        await enqueueMetaLeadProcessingJob(
          {
            incomingLeadId: inserted.id,
            connectionId: input.connectionId,
            accountId: input.accountId,
            externalLeadId: input.externalLeadId,
          },
          tx
        );
        return { incomingLeadId: inserted.id, created: true };
      }

      const [reloaded] = await tx
        .select({ id: adIncomingLeads.id })
        .from(adIncomingLeads)
        .where(
          and(
            eq(adIncomingLeads.platform, "meta"),
            eq(adIncomingLeads.externalLeadId, input.externalLeadId)
          )
        )
        .limit(1);

      return { incomingLeadId: reloaded?.id ?? candidateId, created: false };
    })
  );
}

/**
 * Atomically stages the retrieved Meta lead in `ad_incoming_leads` (idempotent on externalLeadId),
 * finalizes the fenced `ad_sync_jobs` row, updates `ad_webhook_events`, and logs non-PII completion.
 */
export async function persistRetrievedMetaLeadAndFinalizeJob(input: {
  jobId: string;
  lockOwnerId: string;
  webhookEventId: string | null;
  currentMetadata: string | null;
  connectionId: string;
  accountId: string;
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
            eq(adIncomingLeads.platform, "meta"),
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
            platform: "meta",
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
            incomingLeadId,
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
        (!existingLead || existingLead.status === "pending" || existingLead.status === "failed")
      ) {
        await enqueueMetaLeadProcessingJob(
          {
            incomingLeadId,
            connectionId: input.connectionId,
            accountId: input.accountId,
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
          ? "Retrieved and staged Meta lead payload with missing local campaign or form metadata."
          : "Retrieved and staged Meta lead payload.",
        context: JSON.stringify({
          incomingLeadId,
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
 * Transitions a fenced running job to `retrying` (with exponential backoff) or permanent `failed`.
 */
export async function scheduleMetaLeadRetrievalRetryOrFail(input: {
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
}): Promise<{ outcome: "retrying" | "failed" | "lost_lock"; nextRetryCount: number; backoffMs: number }> {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const nextRetryCount = input.currentRetryCount + 1;
  const shouldRetry = input.retryable && nextRetryCount <= SYNC_JOB_CONFIG.MAX_RETRIES;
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
          ? "Transient failure retrieving Meta lead; scheduled retry."
          : "Permanent failure retrieving Meta lead.",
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

export async function listMetaIncomingLeads(query: MetaIncomingLeadsQuery) {
  const conditions = [eq(adIncomingLeads.platform, "meta")];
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
