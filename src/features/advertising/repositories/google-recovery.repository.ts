import crypto from "crypto";
import { and, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adCampaigns,
  adIncomingLeads,
  adLeadForms,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
  adWebhookEvents,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import {
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_RECONCILIATION_JOB_TYPE,
  GOOGLE_RECONCILIATION_MAX_ACCOUNTS_PER_RUN,
  GOOGLE_SYNC_JOB_TYPE,
  getGoogleReconciliationIntervalMinutes,
} from "../constants/google.constants";
import {
  googleAccountReconciliationCheckpointSchema,
  type GoogleAccountReconciliationCheckpoint,
  type GoogleSyncJobType,
} from "../schemas/google-recovery.schema";
import type { GoogleOwnershipScope } from "../schemas/google-oauth.schema";
import {
  classifyPersistedErrorMessage,
  type GoogleErrorCategory,
  type GoogleErrorOrigin,
} from "../utils/google-error-classifier";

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

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON
  }
  return {};
}

function mergeJsonObject(
  raw: string | null,
  patch: Record<string, unknown>
): string {
  return JSON.stringify({ ...parseJsonObject(raw), ...patch });
}

export interface ActiveGoogleAccountForReconciliation {
  accountId: string;
  externalAccountId: string;
  accountName: string;
  connectionId: string;
  ownershipType: "ahs" | "client";
  customerId: string | null;
  mccCustomerId: string;
  checkpoint: GoogleAccountReconciliationCheckpoint;
}

export interface GoogleRecoveryHealthMetrics {
  errorOrigin: GoogleErrorOrigin | null;
  errorCategory: GoogleErrorCategory | null;
  requiresReauthorization: boolean;
  rateLimitResetAt: Date | null;
  accounts: {
    selectedCount: number;
    accessibleCount: number;
    inaccessibleCount: number;
  };
  webhook: {
    totalEvents: number;
    failedEvents: number;
    lastEventAt: Date | null;
  };
  sync: {
    lastMetadataSyncAt: Date | null;
    lastMetadataSyncStatus: string | null;
    lastReconciliationAt: Date | null;
    lastReconciliationStatus: string | null;
    intervalMinutes: number;
  };
  leads: {
    total: number;
    pending: number;
    processed: number;
    duplicate: number;
    failed: number;
    quarantined: number;
    missingMetadataCount: number;
  };
  jobs: {
    pending: number;
    running: number;
    retrying: number;
    failed: number;
    completed: number;
    recentFailed: Array<{
      id: string;
      jobType: string;
      status: string;
      retryCount: number;
      errorMessage: string | null;
      errorOrigin: GoogleErrorOrigin;
      errorCategory: GoogleErrorCategory;
      errorCode: string;
      nextRetryAt: Date | null;
      updatedAt: Date;
    }>;
  };
  recentLogs: Array<{
    id: string;
    jobId: string;
    jobType: string;
    level: string;
    message: string;
    createdAt: Date;
  }>;
  activity: {
    metadataSyncRuns: Array<{
      id: string;
      status: string;
      retryCount: number;
      errorMessage: string | null;
      startedAt: Date | null;
      completedAt: Date | null;
      createdAt: Date;
    }>;
    reconciliationRuns: Array<{
      id: string;
      status: string;
      retryCount: number;
      errorMessage: string | null;
      startedAt: Date | null;
      completedAt: Date | null;
      createdAt: Date;
    }>;
    webhookEvents: Array<{
      id: string;
      eventId: string | null;
      externalLeadId: string | null;
      status: string;
      errorMessage: string | null;
      createdAt: Date;
    }>;
  };
}

export async function acquireGoogleReconciliationJobLock(input: {
  lockOwnerId: string;
  leaseTtlMs: number;
  connectionId?: string | null;
  source: "cron" | "manual";
  metadata?: Record<string, unknown>;
}): Promise<{
  jobId: string;
  recoveredStaleLock: boolean;
  claimedMetadata: Record<string, unknown> | null;
}> {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const leaseExpiresAt = new Date(nowMs + input.leaseTtlMs);

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [runningJob] = await tx
        .select({
          id: adSyncJobs.id,
          leaseExpiresAt: adSyncJobs.leaseExpiresAt,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE),
            eq(adSyncJobs.status, "running")
          )
        )
        .limit(1);

      let recoveredStaleLock = false;

      if (runningJob) {
        const isExpired =
          runningJob.leaseExpiresAt === null ||
          runningJob.leaseExpiresAt.getTime() <= nowMs;

        if (!isExpired) {
          throw new AppError(
            "A Google reconciliation job is already in progress.",
            409,
            "GOOGLE_RECONCILIATION_IN_PROGRESS"
          );
        }

        const recovered = await tx
          .update(adSyncJobs)
          .set({
            status: "failed",
            errorMessage: "Recovered expired Google reconciliation lease.",
            lockOwnerId: null,
            leaseExpiresAt: null,
            completedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(adSyncJobs.id, runningJob.id),
              eq(adSyncJobs.status, "running")
            )
          )
          .returning({ id: adSyncJobs.id });

        if (recovered.length === 0) {
          throw new AppError(
            "A Google reconciliation job is already in progress.",
            409,
            "GOOGLE_RECONCILIATION_IN_PROGRESS"
          );
        }

        await tx.insert(adSyncLogs).values({
          id: crypto.randomUUID(),
          syncJobId: runningJob.id,
          level: "warn",
          message: "Expired Google reconciliation lock recovered by new worker.",
          createdAt: now,
        });
        recoveredStaleLock = true;
      }

      const [pendingJob] = await tx
        .select({
          id: adSyncJobs.id,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE),
            eq(adSyncJobs.status, "pending")
          )
        )
        .orderBy(adSyncJobs.createdAt)
        .limit(1);

      if (pendingJob) {
        const existingMeta = parseJsonObject(pendingJob.metadata);
        const mergedMeta = {
          ...existingMeta,
          ...(input.metadata ?? {}),
          connectionId: input.connectionId ?? existingMeta.connectionId ?? null,
          source: existingMeta.source ?? input.source,
        };

        const claimed = await tx
          .update(adSyncJobs)
          .set({
            status: "running",
            lockOwnerId: input.lockOwnerId,
            leaseExpiresAt,
            startedAt: now,
            updatedAt: now,
            metadata: JSON.stringify(mergedMeta),
          })
          .where(
            and(
              eq(adSyncJobs.id, pendingJob.id),
              eq(adSyncJobs.status, "pending")
            )
          )
          .returning({ id: adSyncJobs.id });

        if (claimed.length > 0) {
          await tx.insert(adSyncLogs).values({
            id: crypto.randomUUID(),
            syncJobId: pendingJob.id,
            level: "info",
            message: `Google reconciliation started (source: ${input.source}).`,
            createdAt: now,
          });
          return {
            jobId: pendingJob.id,
            recoveredStaleLock,
            claimedMetadata: mergedMeta,
          };
        }
      }

      const jobId = crypto.randomUUID();
      const jobMetadata = {
        connectionId: input.connectionId ?? null,
        source: input.source,
        ...(input.metadata ?? {}),
      };

      await tx.insert(adSyncJobs).values({
        id: jobId,
        platform: "google",
        jobType: GOOGLE_RECONCILIATION_JOB_TYPE,
        status: "running",
        retryCount: 0,
        lockOwnerId: input.lockOwnerId,
        leaseExpiresAt,
        startedAt: now,
        metadata: JSON.stringify(jobMetadata),
        createdAt: now,
        updatedAt: now,
      });

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: jobId,
        level: "info",
        message: `Google reconciliation started (source: ${input.source}).`,
        createdAt: now,
      });

      return {
        jobId,
        recoveredStaleLock,
        claimedMetadata: jobMetadata,
      };
    })
  );
}

export async function renewGoogleReconciliationJobLease(input: {
  jobId: string;
  lockOwnerId: string;
  leaseTtlMs: number;
}): Promise<boolean> {
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + input.leaseTtlMs);
  const updated = await db
    .update(adSyncJobs)
    .set({ leaseExpiresAt, updatedAt: now })
    .where(
      and(
        eq(adSyncJobs.id, input.jobId),
        eq(adSyncJobs.lockOwnerId, input.lockOwnerId),
        eq(adSyncJobs.status, "running")
      )
    )
    .returning({ id: adSyncJobs.id });
  return updated.length > 0;
}

export async function appendGoogleReconciliationLog(input: {
  jobId: string;
  level: "info" | "warn" | "error";
  message: string;
  context?: Record<string, unknown>;
}): Promise<void> {
  await db.insert(adSyncLogs).values({
    id: crypto.randomUUID(),
    syncJobId: input.jobId,
    level: input.level,
    message: input.message,
    context: input.context ? JSON.stringify(input.context) : null,
    createdAt: new Date(),
  });
}

export async function finalizeGoogleReconciliationJob(input: {
  jobId: string;
  lockOwnerId: string;
  status: "completed" | "failed";
  metadata?: Record<string, unknown>;
  errorMessage?: string;
  summaryMessage: string;
}): Promise<void> {
  const now = new Date();
  await withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const updated = await tx
        .update(adSyncJobs)
        .set({
          status: input.status,
          errorMessage: input.errorMessage ?? null,
          lockOwnerId: null,
          leaseExpiresAt: null,
          completedAt: now,
          updatedAt: now,
          ...(input.metadata ? { metadata: JSON.stringify(input.metadata) } : {}),
        })
        .where(
          and(
            eq(adSyncJobs.id, input.jobId),
            eq(adSyncJobs.lockOwnerId, input.lockOwnerId),
            eq(adSyncJobs.status, "running")
          )
        )
        .returning({ id: adSyncJobs.id });

      if (updated.length > 0) {
        await tx.insert(adSyncLogs).values({
          id: crypto.randomUUID(),
          syncJobId: input.jobId,
          level: input.status === "completed" ? "info" : "error",
          message: input.summaryMessage,
          createdAt: now,
        });
      }
    })
  );
}

export async function enqueueGoogleReconciliationJob(input: {
  connectionId: string;
  triggeredByUserId: string;
  lookbackHours?: number;
  accountId?: string;
}): Promise<{ jobId: string; status: string; alreadyQueued: boolean }> {
  const nowMs = Date.now();
  const now = new Date(nowMs);

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: adSyncJobs.id,
          status: adSyncJobs.status,
          leaseExpiresAt: adSyncJobs.leaseExpiresAt,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE),
            or(
              eq(adSyncJobs.status, "pending"),
              and(
                eq(adSyncJobs.status, "running"),
                gt(adSyncJobs.leaseExpiresAt, now)
              )
            )
          )
        )
        .limit(1);

      if (existing) {
        return {
          jobId: existing.id,
          status: existing.status,
          alreadyQueued: true,
        };
      }

      const jobId = crypto.randomUUID();
      await tx.insert(adSyncJobs).values({
        id: jobId,
        platform: "google",
        jobType: GOOGLE_RECONCILIATION_JOB_TYPE,
        status: "pending",
        retryCount: 0,
        metadata: JSON.stringify({
          connectionId: input.connectionId,
          triggeredByUserId: input.triggeredByUserId,
          lookbackHours: input.lookbackHours ?? null,
          accountId: input.accountId ?? null,
          source: "manual",
        }),
        createdAt: now,
        updatedAt: now,
      });

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: jobId,
        level: "info",
        message: "Manual Google reconciliation job queued.",
        context: JSON.stringify({
          triggeredByUserId: input.triggeredByUserId,
          lookbackHours: input.lookbackHours ?? null,
          accountId: input.accountId ?? null,
        }),
        createdAt: now,
      });

      return { jobId, status: "pending", alreadyQueued: false };
    })
  );
}

export async function findActiveGoogleAccountsForReconciliation(input: {
  connectionId?: string;
  accountId?: string;
  limit?: number;
}): Promise<ActiveGoogleAccountForReconciliation[]> {
  const conditions = [
    eq(adPlatformAccounts.platform, "google"),
    eq(adPlatformAccounts.assetType, "ad_account"),
    inArray(adPlatformAccounts.status, ["connected", "active"]),
    eq(adPlatformConnections.platform, "google"),
    inArray(adPlatformConnections.status, ["connected", "error"]),
  ];

  if (input.connectionId) {
    conditions.push(eq(adPlatformAccounts.connectionId, input.connectionId));
  }
  if (input.accountId) {
    conditions.push(eq(adPlatformAccounts.id, input.accountId));
  }

  const rows = await db
    .select({
      accountId: adPlatformAccounts.id,
      externalAccountId: adPlatformAccounts.externalAccountId,
      accountName: adPlatformAccounts.name,
      connectionId: adPlatformAccounts.connectionId,
      ownershipType: adPlatformConnections.ownershipType,
      customerId: adPlatformConnections.customerId,
      connectionMetadata: adPlatformConnections.metadata,
      accountMetadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(and(...conditions))
    .orderBy(adPlatformAccounts.name)
    .limit(input.limit ?? GOOGLE_RECONCILIATION_MAX_ACCOUNTS_PER_RUN);

  const results: ActiveGoogleAccountForReconciliation[] = [];
  for (const row of rows) {
    const connMeta = parseJsonObject(row.connectionMetadata);
    const mccCustomerId =
      typeof connMeta.mccCustomerId === "string" ? connMeta.mccCustomerId : "";
    if (!mccCustomerId) continue;

    const accMeta = parseJsonObject(row.accountMetadata);
    const parsedCheckpoint = googleAccountReconciliationCheckpointSchema.safeParse(
      accMeta.reconciliation ?? {}
    );

    results.push({
      accountId: row.accountId,
      externalAccountId: row.externalAccountId,
      accountName: row.accountName,
      connectionId: row.connectionId,
      ownershipType: row.ownershipType === "client" ? "client" : "ahs",
      customerId: row.customerId ?? null,
      mccCustomerId,
      checkpoint: parsedCheckpoint.success ? parsedCheckpoint.data : {},
    });
  }

  return results;
}

export async function updateGoogleAccountReconciliationCheckpoint(input: {
  accountId: string;
  patch: Partial<GoogleAccountReconciliationCheckpoint>;
}): Promise<void> {
  const [account] = await db
    .select({ id: adPlatformAccounts.id, metadata: adPlatformAccounts.metadata })
    .from(adPlatformAccounts)
    .where(eq(adPlatformAccounts.id, input.accountId))
    .limit(1);

  if (!account) return;

  const existingMeta = parseJsonObject(account.metadata);
  const existingCheckpoint =
    existingMeta.reconciliation &&
    typeof existingMeta.reconciliation === "object" &&
    !Array.isArray(existingMeta.reconciliation)
      ? (existingMeta.reconciliation as Record<string, unknown>)
      : {};

  const nextMeta = {
    ...existingMeta,
    reconciliation: {
      ...existingCheckpoint,
      ...input.patch,
    },
  };

  await db
    .update(adPlatformAccounts)
    .set({
      metadata: JSON.stringify(nextMeta),
      updatedAt: new Date(),
    })
    .where(eq(adPlatformAccounts.id, account.id));
}

export async function backfillMissingGoogleIncomingLeadLinks(
  connectionId?: string
): Promise<{ inspected: number; updated: number }> {
  const conditions = [
    eq(adIncomingLeads.platform, "google"),
    or(isNull(adIncomingLeads.campaignId), isNull(adIncomingLeads.formId)),
  ];
  if (connectionId) {
    conditions.push(eq(adIncomingLeads.connectionId, connectionId));
  }

  const rows = await db
    .select({
      id: adIncomingLeads.id,
      connectionId: adIncomingLeads.connectionId,
      accountId: adIncomingLeads.accountId,
      campaignId: adIncomingLeads.campaignId,
      formId: adIncomingLeads.formId,
      normalizedPayload: adIncomingLeads.normalizedPayload,
    })
    .from(adIncomingLeads)
    .where(and(...conditions))
    .limit(200);

  let updated = 0;

  for (const row of rows) {
    const payload = parseJsonObject(row.normalizedPayload);
    const externalFormId =
      typeof payload.externalFormId === "string" ? payload.externalFormId : null;
    const externalCampaignId =
      typeof payload.externalCampaignId === "string"
        ? payload.externalCampaignId
        : null;

    let resolvedFormId = row.formId;
    let resolvedCampaignId = row.campaignId;
    let resolvedAccountId = row.accountId;

    if (!resolvedFormId && externalFormId) {
      const formConds = [
        eq(adLeadForms.platform, "google"),
        eq(adLeadForms.externalFormId, externalFormId),
      ];
      if (resolvedAccountId) {
        formConds.push(eq(adLeadForms.accountId, resolvedAccountId));
      }
      const [formRow] = await db
        .select({
          id: adLeadForms.id,
          accountId: adLeadForms.accountId,
        })
        .from(adLeadForms)
        .where(and(...formConds))
        .limit(1);

      if (formRow) {
        resolvedFormId = formRow.id;
        resolvedAccountId = resolvedAccountId ?? formRow.accountId;
      }
    }

    if (!resolvedCampaignId && externalCampaignId) {
      const campConds = [
        eq(adCampaigns.platform, "google"),
        eq(adCampaigns.externalCampaignId, externalCampaignId),
      ];
      if (resolvedAccountId) {
        campConds.push(eq(adCampaigns.accountId, resolvedAccountId));
      }
      const [campRow] = await db
        .select({
          id: adCampaigns.id,
          accountId: adCampaigns.accountId,
        })
        .from(adCampaigns)
        .where(and(...campConds))
        .limit(1);

      if (campRow) {
        resolvedCampaignId = campRow.id;
        resolvedAccountId = resolvedAccountId ?? campRow.accountId;
      }
    }

    if (
      resolvedFormId !== row.formId ||
      resolvedCampaignId !== row.campaignId ||
      resolvedAccountId !== row.accountId
    ) {
      await db
        .update(adIncomingLeads)
        .set({
          accountId: resolvedAccountId,
          formId: resolvedFormId,
          campaignId: resolvedCampaignId,
        })
        .where(eq(adIncomingLeads.id, row.id));
      updated += 1;
    }
  }

  return { inspected: rows.length, updated };
}

export async function requeueFailedGoogleSyncJobs(input: {
  mode: "single" | "bulk";
  jobId?: string;
  jobType?: GoogleSyncJobType;
  limit: number;
  triggeredByUserId: string;
}): Promise<{ requeuedCount: number; jobIds: string[]; jobTypes: string[] }> {
  const now = new Date();

  return withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const conditions = [
        eq(adSyncJobs.platform, "google"),
        inArray(adSyncJobs.status, ["failed", "retrying"]),
      ];

      if (input.mode === "single" && input.jobId) {
        conditions.push(eq(adSyncJobs.id, input.jobId));
      } else if (input.jobType) {
        conditions.push(eq(adSyncJobs.jobType, input.jobType));
      }

      const candidates = await tx
        .select({
          id: adSyncJobs.id,
          jobType: adSyncJobs.jobType,
          status: adSyncJobs.status,
          webhookEventId: adSyncJobs.webhookEventId,
          metadata: adSyncJobs.metadata,
        })
        .from(adSyncJobs)
        .where(and(...conditions))
        .orderBy(desc(adSyncJobs.updatedAt))
        .limit(input.mode === "single" ? 1 : input.limit);

      if (input.mode === "single" && candidates.length === 0) {
        throw new AppError(
          "Failed or retrying Google sync job not found or not eligible for retry.",
          404,
          "GOOGLE_JOB_NOT_RETRYABLE"
        );
      }

      const requeuedIds: string[] = [];
      const requeuedTypes = new Set<string>();

      for (const job of candidates) {
        const nextMetadata = mergeJsonObject(job.metadata, {
          nextRetryAt: null,
          lastErrorCode: null,
          lastErrorOrigin: null,
          manuallyRetriedBy: input.triggeredByUserId,
          manuallyRetriedAt: now.getTime(),
        });

        const updated = await tx
          .update(adSyncJobs)
          .set({
            status: "pending",
            retryCount: 0,
            lockOwnerId: null,
            leaseExpiresAt: null,
            errorMessage: null,
            completedAt: null,
            metadata: nextMetadata,
            updatedAt: now,
          })
          .where(
            and(
              eq(adSyncJobs.id, job.id),
              inArray(adSyncJobs.status, ["failed", "retrying"])
            )
          )
          .returning({ id: adSyncJobs.id });

        if (updated.length === 0) continue;

        requeuedIds.push(job.id);
        requeuedTypes.add(job.jobType);

        if (job.webhookEventId) {
          await tx
            .update(adWebhookEvents)
            .set({
              status: "received",
              errorMessage: null,
              processedAt: null,
            })
            .where(
              and(
                eq(adWebhookEvents.id, job.webhookEventId),
                eq(adWebhookEvents.status, "failed")
              )
            );
        }

        const metaObj = parseJsonObject(job.metadata);
        if (
          job.jobType === GOOGLE_LEAD_PROCESSING_JOB_TYPE &&
          typeof metaObj.incomingLeadId === "string"
        ) {
          await tx
            .update(adIncomingLeads)
            .set({
              status: "pending",
              errorMessage: null,
              processedAt: null,
            })
            .where(
              and(
                eq(adIncomingLeads.id, metaObj.incomingLeadId),
                eq(adIncomingLeads.status, "failed")
              )
            );
        }

        await tx.insert(adSyncLogs).values({
          id: crypto.randomUUID(),
          syncJobId: job.id,
          level: "info",
          message: "Failed or retrying Google job manually requeued for retry.",
          context: JSON.stringify({
            triggeredByUserId: input.triggeredByUserId,
            jobType: job.jobType,
            previousStatus: job.status,
          }),
          createdAt: now,
        });
      }

      return {
        requeuedCount: requeuedIds.length,
        jobIds: requeuedIds,
        jobTypes: Array.from(requeuedTypes),
      };
    })
  );
}

export async function getGoogleRecoveryHealthMetrics(
  scope: GoogleOwnershipScope
): Promise<GoogleRecoveryHealthMetrics> {
  const intervalMinutes = getGoogleReconciliationIntervalMinutes();
  const emptyMetrics: GoogleRecoveryHealthMetrics = {
    errorOrigin: null,
    errorCategory: null,
    requiresReauthorization: false,
    rateLimitResetAt: null,
    accounts: { selectedCount: 0, accessibleCount: 0, inaccessibleCount: 0 },
    webhook: { totalEvents: 0, failedEvents: 0, lastEventAt: null },
    sync: {
      lastMetadataSyncAt: null,
      lastMetadataSyncStatus: null,
      lastReconciliationAt: null,
      lastReconciliationStatus: null,
      intervalMinutes,
    },
    leads: {
      total: 0,
      pending: 0,
      processed: 0,
      duplicate: 0,
      failed: 0,
      quarantined: 0,
      missingMetadataCount: 0,
    },
    jobs: {
      pending: 0,
      running: 0,
      retrying: 0,
      failed: 0,
      completed: 0,
      recentFailed: [],
    },
    recentLogs: [],
    activity: {
      metadataSyncRuns: [],
      reconciliationRuns: [],
      webhookEvents: [],
    },
  };

  const connConditions =
    scope.ownershipType === "ahs"
      ? and(
          eq(adPlatformConnections.platform, "google"),
          eq(adPlatformConnections.ownershipType, "ahs"),
          isNull(adPlatformConnections.customerId)
        )
      : and(
          eq(adPlatformConnections.platform, "google"),
          eq(adPlatformConnections.ownershipType, "client"),
          eq(adPlatformConnections.customerId, scope.customerId!)
        );

  const [conn] = await db
    .select({
      id: adPlatformConnections.id,
      status: adPlatformConnections.status,
      errorMessage: adPlatformConnections.errorMessage,
    })
    .from(adPlatformConnections)
    .where(connConditions)
    .limit(1);

  if (!conn) {
    return emptyMetrics;
  }

  let errorOrigin: GoogleErrorOrigin | null = null;
  let errorCategory: GoogleErrorCategory | null = null;
  let requiresReauthorization = conn.status === "expired";

  if (conn.errorMessage) {
    const classified = classifyPersistedErrorMessage(conn.errorMessage);
    errorOrigin = classified.origin;
    errorCategory = classified.category;
    requiresReauthorization =
      requiresReauthorization || classified.requiresReauthorization;
  }

  // Child account accessibility summary
  const accountRows = await db
    .select({
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.connectionId, conn.id),
        eq(adPlatformAccounts.assetType, "ad_account"),
        inArray(adPlatformAccounts.status, ["connected", "active"])
      )
    );

  let inaccessibleCount = 0;
  for (const acc of accountRows) {
    const meta = parseJsonObject(acc.metadata);
    if (
      typeof meta.accessibilityError === "string" &&
      meta.accessibilityError.trim().length > 0
    ) {
      inaccessibleCount += 1;
    }
  }
  const selectedCount = accountRows.length;
  const accessibleCount = Math.max(0, selectedCount - inaccessibleCount);

  // Webhook stats
  const webhookTotals = await db
    .select({
      status: adWebhookEvents.status,
      total: count(),
    })
    .from(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        eq(adWebhookEvents.connectionId, conn.id)
      )
    )
    .groupBy(adWebhookEvents.status);

  let totalEvents = 0;
  let failedEvents = 0;
  for (const row of webhookTotals) {
    const n = Number(row.total);
    totalEvents += n;
    if (row.status === "failed") failedEvents = n;
  }

  const [lastWebhook] = await db
    .select({ createdAt: adWebhookEvents.createdAt })
    .from(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        eq(adWebhookEvents.connectionId, conn.id)
      )
    )
    .orderBy(desc(adWebhookEvents.createdAt))
    .limit(1);

  const jobConnectionFilter = or(
    sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') = ${conn.id}`,
    sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') IS NULL`
  );

  const [lastMetadataSync] = await db
    .select({
      status: adSyncJobs.status,
      completedAt: adSyncJobs.completedAt,
      startedAt: adSyncJobs.startedAt,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE),
        jobConnectionFilter
      )
    )
    .orderBy(desc(adSyncJobs.createdAt))
    .limit(1);

  const [lastReconciliation] = await db
    .select({
      status: adSyncJobs.status,
      completedAt: adSyncJobs.completedAt,
      startedAt: adSyncJobs.startedAt,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE),
        jobConnectionFilter
      )
    )
    .orderBy(desc(adSyncJobs.createdAt))
    .limit(1);

  // Incoming leads counts
  const leadGrouped = await db
    .select({
      status: adIncomingLeads.status,
      total: count(),
    })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        eq(adIncomingLeads.connectionId, conn.id)
      )
    )
    .groupBy(adIncomingLeads.status);

  const leads = {
    total: 0,
    pending: 0,
    processed: 0,
    duplicate: 0,
    failed: 0,
    quarantined: 0,
    missingMetadataCount: 0,
  };
  for (const row of leadGrouped) {
    const n = Number(row.total);
    leads.total += n;
    if (row.status === "pending") leads.pending = n;
    if (row.status === "processed") leads.processed = n;
    if (row.status === "duplicate_detected") leads.duplicate = n;
    if (row.status === "failed") leads.failed = n;
    if (row.status === "quarantined") leads.quarantined = n;
  }

  const [missingMetadataRow] = await db
    .select({ total: count() })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "google"),
        eq(adIncomingLeads.connectionId, conn.id),
        or(isNull(adIncomingLeads.campaignId), isNull(adIncomingLeads.formId))
      )
    );
  leads.missingMetadataCount = Number(missingMetadataRow?.total ?? 0);

  // Job queue counts
  const jobGrouped = await db
    .select({
      status: adSyncJobs.status,
      total: count(),
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        jobConnectionFilter,
        inArray(adSyncJobs.jobType, [
          GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
          GOOGLE_LEAD_PROCESSING_JOB_TYPE,
          GOOGLE_SYNC_JOB_TYPE,
          GOOGLE_RECONCILIATION_JOB_TYPE,
        ])
      )
    )
    .groupBy(adSyncJobs.status);

  const jobCounts = {
    pending: 0,
    running: 0,
    retrying: 0,
    failed: 0,
    completed: 0,
  };
  for (const row of jobGrouped) {
    const n = Number(row.total);
    if (row.status === "pending") jobCounts.pending = n;
    if (row.status === "running") jobCounts.running = n;
    if (row.status === "retrying") jobCounts.retrying = n;
    if (row.status === "failed") jobCounts.failed = n;
    if (row.status === "completed") jobCounts.completed = n;
  }

  const recentFailedRows = await db
    .select({
      id: adSyncJobs.id,
      jobType: adSyncJobs.jobType,
      status: adSyncJobs.status,
      retryCount: adSyncJobs.retryCount,
      errorMessage: adSyncJobs.errorMessage,
      metadata: adSyncJobs.metadata,
      updatedAt: adSyncJobs.updatedAt,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        jobConnectionFilter,
        inArray(adSyncJobs.status, ["failed", "retrying"])
      )
    )
    .orderBy(desc(adSyncJobs.updatedAt))
    .limit(15);

  const nowMs = Date.now();
  let maxRateLimitResetMs = 0;

  const recentFailed = recentFailedRows.map((row) => {
    const meta = parseJsonObject(row.metadata);
    const nextRetryMs =
      typeof meta.nextRetryAt === "number" ? meta.nextRetryAt : null;
    const classified = classifyPersistedErrorMessage(
      row.errorMessage ?? "Unknown error",
      { jobType: row.jobType }
    );
    if (
      row.status === "retrying" &&
      classified.isRateLimited &&
      nextRetryMs !== null &&
      nextRetryMs > nowMs &&
      nextRetryMs > maxRateLimitResetMs
    ) {
      maxRateLimitResetMs = nextRetryMs;
    }

    return {
      id: row.id,
      jobType: row.jobType,
      status: row.status,
      retryCount: row.retryCount,
      errorMessage: row.errorMessage,
      errorOrigin:
        (typeof meta.lastErrorOrigin === "string"
          ? (meta.lastErrorOrigin as GoogleErrorOrigin)
          : null) ?? classified.origin,
      errorCategory: classified.category,
      errorCode:
        typeof meta.lastErrorCode === "string"
          ? meta.lastErrorCode
          : classified.errorCode,
      nextRetryAt: nextRetryMs !== null ? new Date(nextRetryMs) : null,
      updatedAt: row.updatedAt,
    };
  });

  // Recent sync logs & activity history
  const [recentLogRows, metadataSyncRunsResult, reconciliationRunsResult, webhookEventsResult] =
    await Promise.all([
      db
        .select({
          id: adSyncLogs.id,
          jobId: adSyncLogs.syncJobId,
          jobType: adSyncJobs.jobType,
          level: adSyncLogs.level,
          message: adSyncLogs.message,
          createdAt: adSyncLogs.createdAt,
        })
        .from(adSyncLogs)
        .innerJoin(adSyncJobs, eq(adSyncLogs.syncJobId, adSyncJobs.id))
        .where(and(eq(adSyncJobs.platform, "google"), jobConnectionFilter))
        .orderBy(desc(adSyncLogs.createdAt))
        .limit(20),
      db
        .select({
          id: adSyncJobs.id,
          status: adSyncJobs.status,
          retryCount: adSyncJobs.retryCount,
          errorMessage: adSyncJobs.errorMessage,
          startedAt: adSyncJobs.startedAt,
          completedAt: adSyncJobs.completedAt,
          createdAt: adSyncJobs.createdAt,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE),
            jobConnectionFilter
          )
        )
        .orderBy(desc(adSyncJobs.createdAt))
        .limit(15),
      db
        .select({
          id: adSyncJobs.id,
          status: adSyncJobs.status,
          retryCount: adSyncJobs.retryCount,
          errorMessage: adSyncJobs.errorMessage,
          startedAt: adSyncJobs.startedAt,
          completedAt: adSyncJobs.completedAt,
          createdAt: adSyncJobs.createdAt,
        })
        .from(adSyncJobs)
        .where(
          and(
            eq(adSyncJobs.platform, "google"),
            eq(adSyncJobs.jobType, GOOGLE_RECONCILIATION_JOB_TYPE),
            jobConnectionFilter
          )
        )
        .orderBy(desc(adSyncJobs.createdAt))
        .limit(15),
      db
        .select({
          id: adWebhookEvents.id,
          eventId: adWebhookEvents.eventId,
          externalLeadId: adWebhookEvents.externalLeadId,
          status: adWebhookEvents.status,
          errorMessage: adWebhookEvents.errorMessage,
          createdAt: adWebhookEvents.createdAt,
        })
        .from(adWebhookEvents)
        .where(
          and(
            eq(adWebhookEvents.platform, "google"),
            or(
              eq(adWebhookEvents.connectionId, conn.id),
              isNull(adWebhookEvents.connectionId)
            )
          )
        )
        .orderBy(desc(adWebhookEvents.createdAt))
        .limit(15),
    ]);

  return {
    errorOrigin,
    errorCategory,
    requiresReauthorization,
    rateLimitResetAt:
      maxRateLimitResetMs > 0 ? new Date(maxRateLimitResetMs) : null,
    accounts: {
      selectedCount,
      accessibleCount,
      inaccessibleCount,
    },
    webhook: {
      totalEvents,
      failedEvents,
      lastEventAt: lastWebhook?.createdAt ?? null,
    },
    sync: {
      lastMetadataSyncAt:
        lastMetadataSync?.completedAt ?? lastMetadataSync?.startedAt ?? null,
      lastMetadataSyncStatus: lastMetadataSync?.status ?? null,
      lastReconciliationAt:
        lastReconciliation?.completedAt ?? lastReconciliation?.startedAt ?? null,
      lastReconciliationStatus: lastReconciliation?.status ?? null,
      intervalMinutes,
    },
    leads,
    jobs: {
      ...jobCounts,
      recentFailed,
    },
    recentLogs: recentLogRows,
    activity: {
      metadataSyncRuns: metadataSyncRunsResult,
      reconciliationRuns: reconciliationRunsResult,
      webhookEvents: webhookEventsResult,
    },
  };
}
