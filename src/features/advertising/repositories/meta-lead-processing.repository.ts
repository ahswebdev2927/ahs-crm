import crypto from "crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, type DbExecutor } from "@/db";
import {
  adAdGroups,
  adAds,
  adCampaigns,
  adIncomingLeads,
  adSyncJobs,
  adSyncLogs,
} from "@/db/schema";
import {
  META_LEAD_PROCESSING_JOB_TYPE,
  META_LEAD_PROCESSING_MAX_RETRIES,
} from "../constants/meta.constants";
import { computeMetaRetryBackoffMs } from "../utils/meta-backoff";
import { metaLeadProcessingJobMetadataSchema } from "../schemas/meta-lead.schema";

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

export async function withMetaProcessingSqliteRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 10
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

function parseJobNextRetryAt(rawMetadata: string | null): number | null {
  if (!rawMetadata) return null;
  try {
    const parsed = metaLeadProcessingJobMetadataSchema.safeParse(JSON.parse(rawMetadata));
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

export interface ClaimedMetaLeadProcessingJob {
  id: string;
  idempotencyKey: string | null;
  retryCount: number;
  metadata: string | null;
  recoveredStaleLock: boolean;
}

export type ClaimMetaLeadProcessingJobResult =
  | { status: "claimed"; job: ClaimedMetaLeadProcessingJob }
  | { status: "locked" }
  | { status: "empty" };

export interface MetaIncomingLeadRecord {
  id: string;
  platform: "meta" | "google" | "csv" | "excel";
  connectionId: string | null;
  accountId: string | null;
  campaignId: string | null;
  formId: string | null;
  externalLeadId: string | null;
  rawPayload: string;
  normalizedPayload: string | null;
  status: "pending" | "processed" | "duplicate_detected" | "failed" | "quarantined";
  duplicateOfLeadId: string | null;
  crmLeadId: string | null;
  errorMessage: string | null;
  processedAt: Date | null;
  createdAt: Date;
}

/**
 * Idempotently enqueues a durable `meta_lead_processing` job in `ad_sync_jobs`
 * keyed by `incomingLeadId`. Safe to call inside a staging transaction.
 */
export async function enqueueMetaLeadProcessingJob(
  input: {
    incomingLeadId: string;
    connectionId?: string | null;
    accountId?: string | null;
    externalLeadId?: string | null;
  },
  executor: DbExecutor = db
): Promise<{ jobId: string; enqueued: boolean }> {
  const now = new Date();
  const jobId = crypto.randomUUID();
  const metadata = JSON.stringify({
    incomingLeadId: input.incomingLeadId,
    connectionId: input.connectionId ?? null,
    accountId: input.accountId ?? null,
    externalLeadId: input.externalLeadId ?? null,
    nextRetryAt: null,
    lastErrorCode: null,
  });

  const inserted = await executor
    .insert(adSyncJobs)
    .values({
      id: jobId,
      platform: "meta",
      jobType: META_LEAD_PROCESSING_JOB_TYPE,
      idempotencyKey: input.incomingLeadId,
      status: "pending",
      retryCount: 0,
      metadata,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: adSyncJobs.id });

  if (inserted.length > 0) {
    return { jobId: inserted[0].id, enqueued: true };
  }

  const [existing] = await executor
    .select({ id: adSyncJobs.id })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_LEAD_PROCESSING_JOB_TYPE),
        eq(adSyncJobs.idempotencyKey, input.incomingLeadId)
      )
    )
    .limit(1);

  return { jobId: existing?.id ?? jobId, enqueued: false };
}

/**
 * Atomically claims the next pending or due retrying `meta_lead_processing` job,
 * enforcing single-running-job lock and recovering expired leases.
 */
export async function claimNextPendingMetaLeadProcessingJob(input: {
  lockOwnerId: string;
  leaseTtlMs: number;
  nowMs?: number;
}): Promise<ClaimMetaLeadProcessingJobResult> {
  const nowMs = input.nowMs ?? Date.now();
  const now = new Date(nowMs);
  const leaseExpiresAt = new Date(nowMs + input.leaseTtlMs);

  return withMetaProcessingSqliteRetry(() =>
    db.transaction(async (tx) => {
      const [runningJob] = await tx
        .select({
          id: adSyncJobs.id,
          retryCount: adSyncJobs.retryCount,
          leaseExpiresAt: adSyncJobs.leaseExpiresAt,
          startedAt: adSyncJobs.startedAt,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "meta"),
            eq(adSyncJobs.jobType, META_LEAD_PROCESSING_JOB_TYPE),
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
        const canRetry = nextRetryCount <= META_LEAD_PROCESSING_MAX_RETRIES;

        await tx
          .update(adSyncJobs)
          .set({
            status: canRetry ? "retrying" : "failed",
            retryCount: nextRetryCount,
            lockOwnerId: null,
            leaseExpiresAt: null,
            errorMessage: "Lead processing worker lease expired and was recovered.",
            metadata: mergeJobMetadata(runningJob.metadata, {
              nextRetryAt: canRetry ? nowMs : null,
              lastErrorCode: "META_PROCESSING_LEASE_EXPIRED",
            }),
            completedAt: canRetry ? null : now,
            updatedAt: now,
          })
          .where(and(eq(adSyncJobs.id, runningJob.id), eq(adSyncJobs.status, "running")));

        await tx.insert(adSyncLogs).values({
          id: crypto.randomUUID(),
          syncJobId: runningJob.id,
          level: "warn",
          message: "Recovered expired meta_lead_processing job lease.",
          context: JSON.stringify({ nextRetryCount, canRetry }),
          createdAt: now,
        });

        recoveredStaleLock = true;
      }

      const candidates = await tx
        .select({
          id: adSyncJobs.id,
          idempotencyKey: adSyncJobs.idempotencyKey,
          retryCount: adSyncJobs.retryCount,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "meta"),
            eq(adSyncJobs.jobType, META_LEAD_PROCESSING_JOB_TYPE),
            inArray(adSyncJobs.status, ["pending", "retrying"])
          )
        )
        .orderBy(asc(adSyncJobs.createdAt))
        .limit(20);

      const dueJob = candidates.find((candidate) => {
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
          startedAt: now,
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
          idempotencyKey: adSyncJobs.idempotencyKey,
          retryCount: adSyncJobs.retryCount,
          metadata: adSyncJobs.metadata,
        });

      if (claimed.length === 0) {
        return { status: "empty" };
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

/**
 * Marks a claimed `meta_lead_processing` job completed inside the caller's transaction,
 * fenced by `lockOwnerId` and `status = 'running'`. Returning `false` must abort the transaction.
 */
export async function finalizeMetaLeadProcessingJob(
  input: {
    jobId: string;
    lockOwnerId: string;
    incomingLeadId: string;
    outcome: string;
    crmLeadId?: string | null;
    duplicateOfLeadId?: string | null;
    currentMetadata?: string | null;
  },
  executor: DbExecutor = db
): Promise<boolean> {
  const now = new Date();
  const updated = await executor
    .update(adSyncJobs)
    .set({
      status: "completed",
      lockOwnerId: null,
      leaseExpiresAt: null,
      errorMessage: null,
      metadata: mergeJobMetadata(input.currentMetadata ?? null, {
        incomingLeadId: input.incomingLeadId,
        outcome: input.outcome,
        crmLeadId: input.crmLeadId ?? null,
        duplicateOfLeadId: input.duplicateOfLeadId ?? null,
        nextRetryAt: null,
        lastErrorCode: null,
      }),
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(adSyncJobs.id, input.jobId),
        eq(adSyncJobs.status, "running"),
        eq(adSyncJobs.lockOwnerId, input.lockOwnerId)
      )
    )
    .returning({ id: adSyncJobs.id });

  if (updated.length !== 1) {
    return false;
  }

  await executor.insert(adSyncLogs).values({
    id: crypto.randomUUID(),
    syncJobId: input.jobId,
    level: "info",
    message: `Meta lead processing finalized (${input.outcome}).`,
    context: JSON.stringify({
      incomingLeadId: input.incomingLeadId,
      outcome: input.outcome,
      crmLeadId: input.crmLeadId ?? null,
      duplicateOfLeadId: input.duplicateOfLeadId ?? null,
    }),
    createdAt: now,
  });

  return true;
}

/**
 * Schedules exponential backoff retry or terminal failure for a claimed `meta_lead_processing` job.
 */
export async function scheduleMetaLeadProcessingRetryOrFail(input: {
  jobId: string;
  lockOwnerId: string;
  incomingLeadId?: string | null;
  currentMetadata: string | null;
  currentRetryCount: number;
  retryable: boolean;
  errorCode: string;
  errorMessage: string;
  nowMs?: number;
}): Promise<{ outcome: "retrying" | "failed" | "lost_lock"; nextRetryCount: number }> {
  const nowMs = input.nowMs ?? Date.now();
  const now = new Date(nowMs);
  const nextRetryCount = input.currentRetryCount + 1;
  const shouldRetry = input.retryable && nextRetryCount <= META_LEAD_PROCESSING_MAX_RETRIES;
  const backoffMs = shouldRetry
    ? computeMetaRetryBackoffMs({ retryCount: input.currentRetryCount })
    : 0;
  const nextRetryAt = shouldRetry ? nowMs + backoffMs : null;

  return withMetaProcessingSqliteRetry(() =>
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
            eq(adSyncJobs.status, "running"),
            eq(adSyncJobs.lockOwnerId, input.lockOwnerId)
          )
        )
        .returning({ id: adSyncJobs.id });

      if (updated.length === 0) {
        return { outcome: "lost_lock" as const, nextRetryCount };
      }

      if (!shouldRetry && input.incomingLeadId) {
        await tx
          .update(adIncomingLeads)
          .set({
            status: "failed",
            errorMessage: input.errorMessage,
            processedAt: now,
          })
          .where(
            and(
              eq(adIncomingLeads.id, input.incomingLeadId),
              inArray(adIncomingLeads.status, ["pending", "failed"])
            )
          );
      }

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: input.jobId,
        level: shouldRetry ? "warn" : "error",
        message: shouldRetry
          ? `Meta lead processing scheduled for retry (${input.errorCode}).`
          : `Meta lead processing failed permanently (${input.errorCode}).`,
        context: JSON.stringify({
          errorCode: input.errorCode,
          nextRetryCount,
          nextRetryAt,
        }),
        createdAt: now,
      });

      return {
        outcome: shouldRetry ? ("retrying" as const) : ("failed" as const),
        nextRetryCount,
      };
    })
  );
}

export async function findMetaIncomingLeadForProcessing(
  incomingLeadId: string,
  executor: DbExecutor = db
): Promise<MetaIncomingLeadRecord | null> {
  const [row] = await executor
    .select()
    .from(adIncomingLeads)
    .where(and(eq(adIncomingLeads.id, incomingLeadId), eq(adIncomingLeads.platform, "meta")))
    .limit(1);

  return (row as MetaIncomingLeadRecord | undefined) ?? null;
}

export async function markIncomingLeadQuarantined(
  incomingLeadId: string,
  reason: string,
  executor: DbExecutor = db
): Promise<void> {
  await executor
    .update(adIncomingLeads)
    .set({
      status: "quarantined",
      errorMessage: reason,
      processedAt: new Date(),
    })
    .where(eq(adIncomingLeads.id, incomingLeadId));
}

/**
 * Resolves internal `ad_ads.id` from Meta's external `ad_id` for 3-tier assignment precedence.
 */
export async function resolveInternalMetaAdId(
  params: {
    accountId?: string | null;
    externalAdId?: string | null;
  },
  executor: DbExecutor = db
): Promise<string | null> {
  if (!params.externalAdId || params.externalAdId.trim() === "") {
    return null;
  }

  const conditions = [
    eq(adCampaigns.platform, "meta"),
    eq(adAds.externalAdId, params.externalAdId.trim()),
  ];

  if (params.accountId) {
    conditions.push(eq(adCampaigns.accountId, params.accountId));
  }

  const [row] = await executor
    .select({ id: adAds.id })
    .from(adAds)
    .innerJoin(adAdGroups, eq(adAds.adGroupId, adAdGroups.id))
    .innerJoin(adCampaigns, eq(adAdGroups.campaignId, adCampaigns.id))
    .where(and(...conditions))
    .limit(1);

  if (row?.id) return row.id;

  // Fallback without accountId filter in case ad was synced under a linked ad account
  if (params.accountId) {
    const [fallbackRow] = await executor
      .select({ id: adAds.id })
      .from(adAds)
      .innerJoin(adAdGroups, eq(adAds.adGroupId, adAdGroups.id))
      .innerJoin(adCampaigns, eq(adAdGroups.campaignId, adCampaigns.id))
      .where(
        and(
          eq(adCampaigns.platform, "meta"),
          eq(adAds.externalAdId, params.externalAdId.trim())
        )
      )
      .limit(1);
    return fallbackRow?.id ?? null;
  }

  return null;
}
