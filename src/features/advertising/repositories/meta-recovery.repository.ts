import crypto from "crypto";
import { and, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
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
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import {
  META_LEAD_PROCESSING_JOB_TYPE,
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_RECONCILIATION_JOB_TYPE,
  META_RECONCILIATION_MAX_FORMS_PER_RUN,
  META_SYNC_JOB_TYPE,
} from "../constants/meta.constants";
import {
  metaFormReconciliationCheckpointSchema,
  type MetaFormReconciliationCheckpoint,
  type MetaSyncJobType,
} from "../schemas/meta-recovery.schema";
import type { MetaOwnershipScope } from "../schemas/meta-oauth.schema";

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

function mergeJsonObject(raw: string | null, patch: Record<string, unknown>): string {
  return JSON.stringify({ ...parseJsonObject(raw), ...patch });
}

export interface ActiveMetaFormForReconciliation {
  formId: string;
  externalFormId: string;
  formName: string;
  formStatus: string;
  accountId: string;
  externalPageId: string;
  pageName: string;
  encryptedPageAccessToken: string;
  connectionId: string;
  checkpoint: MetaFormReconciliationCheckpoint;
}

export async function acquireMetaReconciliationJobLock(input: {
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

  return withSqliteBusyRetry(() => db.transaction(async (tx) => {
    const [runningJob] = await tx
      .select({
        id: adSyncJobs.id,
        leaseExpiresAt: adSyncJobs.leaseExpiresAt,
        metadata: adSyncJobs.metadata,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_RECONCILIATION_JOB_TYPE),
          eq(adSyncJobs.status, "running")
        )
      )
      .limit(1);

    let recoveredStaleLock = false;

    if (runningJob) {
      const expired = !runningJob.leaseExpiresAt || runningJob.leaseExpiresAt.getTime() <= nowMs;
      if (!expired) {
        throw new AppError(
          "A Meta reconciliation run is already in progress.",
          409,
          "META_RECONCILIATION_IN_PROGRESS"
        );
      }

      await tx
        .update(adSyncJobs)
        .set({
          status: "failed",
          lockOwnerId: null,
          leaseExpiresAt: null,
          completedAt: now,
          errorMessage: "Reconciliation worker lease expired and was recovered.",
          updatedAt: now,
        })
        .where(and(eq(adSyncJobs.id, runningJob.id), eq(adSyncJobs.status, "running")));

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: runningJob.id,
        level: "warn",
        message: "Recovered expired Meta reconciliation worker lease.",
        createdAt: now,
      });

      recoveredStaleLock = true;
    }

    const [pendingJob] = await tx
      .select({
        id: adSyncJobs.id,
        metadata: adSyncJobs.metadata,
        startedAt: adSyncJobs.startedAt,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_RECONCILIATION_JOB_TYPE),
          inArray(adSyncJobs.status, ["pending", "retrying"])
        )
      )
      .orderBy(adSyncJobs.createdAt)
      .limit(1);

    if (pendingJob) {
      const existingMeta = parseJsonObject(pendingJob.metadata);
      const explicitPatch: Record<string, unknown> = { source: input.source };
      if (input.metadata) {
        for (const [key, val] of Object.entries(input.metadata)) {
          if (val !== null && val !== undefined) {
            explicitPatch[key] = val;
          }
        }
      }
      const merged = JSON.stringify({ ...existingMeta, ...explicitPatch });
      await tx
        .update(adSyncJobs)
        .set({
          status: "running",
          lockOwnerId: input.lockOwnerId,
          heartbeatAt: now,
          leaseExpiresAt,
          startedAt: pendingJob.startedAt ?? now,
          metadata: merged,
          updatedAt: now,
        })
        .where(eq(adSyncJobs.id, pendingJob.id));

      return {
        jobId: pendingJob.id,
        recoveredStaleLock,
        claimedMetadata: existingMeta,
      };
    }

    const jobId = crypto.randomUUID();
    await tx.insert(adSyncJobs).values({
      id: jobId,
      platform: "meta",
      jobType: META_RECONCILIATION_JOB_TYPE,
      status: "running",
      lockOwnerId: input.lockOwnerId,
      heartbeatAt: now,
      leaseExpiresAt,
      metadata: JSON.stringify({
        connectionId: input.connectionId ?? null,
        source: input.source,
        ...(input.metadata ?? {}),
      }),
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return { jobId, recoveredStaleLock, claimedMetadata: null };
  }));
}

export async function renewMetaReconciliationJobLease(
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

export async function appendMetaReconciliationLog(
  syncJobId: string,
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>
): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.insert(adSyncLogs).values({
      id: crypto.randomUUID(),
      syncJobId,
      level,
      message,
      context: context ? JSON.stringify(context) : null,
      createdAt: new Date(),
    })
  );
}

export async function finalizeMetaReconciliationJob(input: {
  jobId: string;
  lockOwnerId: string;
  status: "completed" | "failed";
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
  summaryMessage: string;
}): Promise<boolean> {
  const now = new Date();
  return withSqliteBusyRetry(() => db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: adSyncJobs.id, metadata: adSyncJobs.metadata })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.id, input.jobId),
          eq(adSyncJobs.lockOwnerId, input.lockOwnerId),
          eq(adSyncJobs.status, "running")
        )
      )
      .limit(1);

    if (!existing) return false;

    await tx
      .update(adSyncJobs)
      .set({
        status: input.status,
        lockOwnerId: null,
        leaseExpiresAt: null,
        errorMessage: input.errorMessage ?? null,
        metadata: input.metadata
          ? mergeJsonObject(existing.metadata, input.metadata)
          : existing.metadata,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(adSyncJobs.id, existing.id));

    await tx.insert(adSyncLogs).values({
      id: crypto.randomUUID(),
      syncJobId: existing.id,
      level: input.status === "completed" ? "info" : "error",
      message: input.summaryMessage,
      context: input.metadata ? JSON.stringify(input.metadata) : null,
      createdAt: now,
    });

    return true;
  }));
}

export async function enqueueMetaReconciliationJob(input: {
  connectionId: string;
  triggeredByUserId: string;
  lookbackHours?: number;
  formId?: string;
}): Promise<{ jobId: string; status: string; alreadyQueued: boolean }> {
  const now = new Date();

  return withSqliteBusyRetry(() => db.transaction(async (tx) => {
    const existingJobs = await tx
      .select({
        id: adSyncJobs.id,
        status: adSyncJobs.status,
        metadata: adSyncJobs.metadata,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_RECONCILIATION_JOB_TYPE),
          inArray(adSyncJobs.status, ["pending", "running", "retrying"])
        )
      )
      .orderBy(desc(adSyncJobs.createdAt))
      .limit(10);

    const matching = existingJobs.find((job) => {
      const meta = parseJsonObject(job.metadata);
      return meta.connectionId === input.connectionId || !meta.connectionId;
    });

    if (matching) {
      return {
        jobId: matching.id,
        status: matching.status,
        alreadyQueued: true,
      };
    }

    const jobId = crypto.randomUUID();
    await tx.insert(adSyncJobs).values({
      id: jobId,
      platform: "meta",
      jobType: META_RECONCILIATION_JOB_TYPE,
      status: "pending",
      metadata: JSON.stringify({
        connectionId: input.connectionId,
        triggeredByUserId: input.triggeredByUserId,
        lookbackHours: input.lookbackHours ?? null,
        formId: input.formId ?? null,
        source: "manual",
      }),
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(adSyncLogs).values({
      id: crypto.randomUUID(),
      syncJobId: jobId,
      level: "info",
      message: "Manual Meta reconciliation job queued.",
      context: JSON.stringify({
        connectionId: input.connectionId,
        triggeredByUserId: input.triggeredByUserId,
      }),
      createdAt: now,
    });

    return {
      jobId,
      status: "pending",
      alreadyQueued: false,
    };
  }));
}

export async function findActiveMetaFormsForReconciliation(input?: {
  connectionId?: string;
  formId?: string;
  limit?: number;
}): Promise<ActiveMetaFormForReconciliation[]> {
  const limit = input?.limit ?? META_RECONCILIATION_MAX_FORMS_PER_RUN;
  const nowMs = Date.now();

  const conditions = [
    eq(adLeadForms.platform, "meta"),
    eq(adPlatformAccounts.platform, "meta"),
    eq(adPlatformAccounts.assetType, "page"),
    eq(adPlatformAccounts.status, "connected"),
    eq(adPlatformConnections.platform, "meta"),
    eq(adPlatformConnections.status, "connected"),
  ];

  if (input?.connectionId) {
    conditions.push(eq(adPlatformConnections.id, input.connectionId));
  }
  if (input?.formId) {
    conditions.push(eq(adLeadForms.id, input.formId));
  }

  const rows = await db
    .select({
      formId: adLeadForms.id,
      externalFormId: adLeadForms.externalFormId,
      formName: adLeadForms.name,
      formStatus: adLeadForms.status,
      formMetadata: adLeadForms.metadata,
      accountId: adPlatformAccounts.id,
      externalPageId: adPlatformAccounts.externalAccountId,
      pageName: adPlatformAccounts.name,
      encryptedPageAccessToken: adPlatformAccounts.accessToken,
      connectionId: adPlatformConnections.id,
      connectionMetadata: adPlatformConnections.metadata,
    })
    .from(adLeadForms)
    .innerJoin(adPlatformAccounts, eq(adLeadForms.accountId, adPlatformAccounts.id))
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(and(...conditions))
    .orderBy(adLeadForms.updatedAt)
    .limit(limit);

  const results: ActiveMetaFormForReconciliation[] = [];

  for (const row of rows) {
    if (!row.encryptedPageAccessToken) continue;

    const connMeta = parseJsonObject(row.connectionMetadata);
    if (connMeta.requiresReauthorization === true) continue;
    if (typeof connMeta.rateLimitedUntil === "number" && connMeta.rateLimitedUntil > nowMs) {
      continue;
    }

    const formMeta = parseJsonObject(row.formMetadata);
    const checkpointParsed = metaFormReconciliationCheckpointSchema.safeParse(
      formMeta.reconciliation ?? {}
    );

    results.push({
      formId: row.formId,
      externalFormId: row.externalFormId,
      formName: row.formName,
      formStatus: row.formStatus,
      accountId: row.accountId,
      externalPageId: row.externalPageId,
      pageName: row.pageName,
      encryptedPageAccessToken: row.encryptedPageAccessToken,
      connectionId: row.connectionId,
      checkpoint: checkpointParsed.success ? checkpointParsed.data : {},
    });
  }

  return results;
}

export async function updateMetaFormReconciliationCheckpoint(
  formId: string,
  checkpoint: MetaFormReconciliationCheckpoint
): Promise<void> {
  const [existing] = await db
    .select({ id: adLeadForms.id, metadata: adLeadForms.metadata })
    .from(adLeadForms)
    .where(eq(adLeadForms.id, formId))
    .limit(1);

  if (!existing) return;

  const existingMeta = parseJsonObject(existing.metadata);
  const prevCheckpoint =
    existingMeta.reconciliation && typeof existingMeta.reconciliation === "object"
      ? (existingMeta.reconciliation as Record<string, unknown>)
      : {};

  const nextMetadata = JSON.stringify({
    ...existingMeta,
    reconciliation: {
      ...prevCheckpoint,
      ...checkpoint,
    },
  });

  await db
    .update(adLeadForms)
    .set({
      metadata: nextMetadata,
      updatedAt: new Date(),
    })
    .where(eq(adLeadForms.id, formId));
}

/**
 * Idempotently backfills missing `formId` and `campaignId` links on `ad_incoming_leads`
 * using newly synced `ad_lead_forms` and `ad_ads` hierarchy.
 */
export async function backfillMissingIncomingLeadLinks(
  connectionId?: string
): Promise<{ inspected: number; updated: number }> {
  const conditions = [
    eq(adIncomingLeads.platform, "meta"),
    or(isNull(adIncomingLeads.campaignId), isNull(adIncomingLeads.formId)),
  ];
  if (connectionId) {
    conditions.push(eq(adIncomingLeads.connectionId, connectionId));
  }

  const rows = await db
    .select({
      id: adIncomingLeads.id,
      campaignId: adIncomingLeads.campaignId,
      formId: adIncomingLeads.formId,
      rawPayload: adIncomingLeads.rawPayload,
    })
    .from(adIncomingLeads)
    .where(and(...conditions))
    .limit(200);

  let updated = 0;

  for (const row of rows) {
    const raw = parseJsonObject(row.rawPayload);
    const externalFormId = typeof raw.form_id === "string" ? raw.form_id : null;
    const externalAdId = typeof raw.ad_id === "string" ? raw.ad_id : null;
    const externalCampaignId =
      typeof raw.campaign_id === "string" ? raw.campaign_id : null;

    let resolvedFormId = row.formId;
    let resolvedCampaignId = row.campaignId;

    if (!resolvedFormId && externalFormId) {
      const [formRow] = await db
        .select({ id: adLeadForms.id })
        .from(adLeadForms)
        .where(
          and(
            eq(adLeadForms.platform, "meta"),
            eq(adLeadForms.externalFormId, externalFormId)
          )
        )
        .limit(1);
      if (formRow) resolvedFormId = formRow.id;
    }

    if (!resolvedCampaignId && externalAdId) {
      const [adRow] = await db
        .select({
          campaignId: adCampaigns.id,
          leadFormId: adAds.leadFormId,
        })
        .from(adAds)
        .innerJoin(adAdGroups, eq(adAds.adGroupId, adAdGroups.id))
        .innerJoin(adCampaigns, eq(adAdGroups.campaignId, adCampaigns.id))
        .where(and(eq(adCampaigns.platform, "meta"), eq(adAds.externalAdId, externalAdId)))
        .limit(1);

      if (adRow) {
        resolvedCampaignId = adRow.campaignId;
        if (!resolvedFormId && adRow.leadFormId) {
          resolvedFormId = adRow.leadFormId;
        }
      }
    }

    if (!resolvedCampaignId && externalCampaignId) {
      const [campaignRow] = await db
        .select({ id: adCampaigns.id })
        .from(adCampaigns)
        .where(
          and(
            eq(adCampaigns.platform, "meta"),
            eq(adCampaigns.externalCampaignId, externalCampaignId)
          )
        )
        .limit(1);
      if (campaignRow) resolvedCampaignId = campaignRow.id;
    }

    if (resolvedFormId !== row.formId || resolvedCampaignId !== row.campaignId) {
      await db
        .update(adIncomingLeads)
        .set({
          formId: resolvedFormId,
          campaignId: resolvedCampaignId,
        })
        .where(eq(adIncomingLeads.id, row.id));
      updated += 1;
    }
  }

  return { inspected: rows.length, updated };
}

export async function requeueFailedMetaSyncJobs(input: {
  mode: "single" | "bulk";
  jobId?: string;
  jobType?: MetaSyncJobType;
  limit: number;
  triggeredByUserId: string;
}): Promise<{ requeuedCount: number; jobIds: string[]; jobTypes: string[] }> {
  const now = new Date();

  return withSqliteBusyRetry(() => db.transaction(async (tx) => {
    const conditions = [
      eq(adSyncJobs.platform, "meta"),
      eq(adSyncJobs.status, "failed"),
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
        webhookEventId: adSyncJobs.webhookEventId,
        metadata: adSyncJobs.metadata,
      })
      .from(adSyncJobs)
      .where(and(...conditions))
      .orderBy(desc(adSyncJobs.updatedAt))
      .limit(input.mode === "single" ? 1 : input.limit);

    if (input.mode === "single" && candidates.length === 0) {
      throw new AppError(
        "Failed Meta sync job not found or not eligible for retry.",
        404,
        "META_JOB_NOT_RETRYABLE"
      );
    }

    const requeuedIds: string[] = [];
    const requeuedTypes = new Set<string>();

    for (const job of candidates) {
      const nextMetadata = mergeJsonObject(job.metadata, {
        nextRetryAt: null,
        lastErrorCode: null,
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
        .where(and(eq(adSyncJobs.id, job.id), eq(adSyncJobs.status, "failed")))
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
        job.jobType === META_LEAD_PROCESSING_JOB_TYPE &&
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
        message: "Failed job manually requeued for retry.",
        context: JSON.stringify({
          triggeredByUserId: input.triggeredByUserId,
          jobType: job.jobType,
        }),
        createdAt: now,
      });
    }

    return {
      requeuedCount: requeuedIds.length,
      jobIds: requeuedIds,
      jobTypes: Array.from(requeuedTypes),
    };
  }));
}

export interface MetaIntegrationHealthSnapshot {
  connection: {
    id: string;
    name: string;
    status: "connected" | "disconnected" | "expired" | "error";
    healthState:
      | "healthy"
      | "rate_limited"
      | "expired"
      | "permission_required"
      | "error"
      | "disconnected";
    errorMessage: string | null;
    requiresReauthorization: boolean;
    tokenExpiresAt: Date | null;
    tokenExpiresInSeconds: number | null;
    connectedPagesCount: number;
    connectedAdAccountsCount: number;
  } | null;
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
  };
  leads: {
    missingMetadataCount: number;
    failedCount: number;
    quarantinedCount: number;
  };
  jobs: {
    countsByType: Record<string, Record<string, number>>;
    recentFailedJobs: Array<{
      id: string;
      jobType: string;
      retryCount: number;
      errorMessage: string | null;
      lastErrorCode: string | null;
      updatedAt: Date;
    }>;
  };
  activity?: {
    metadataSyncRuns: Array<{
      id: string;
      status: string;
      startedAt: Date | null;
      completedAt: Date | null;
      createdAt: Date;
      errorMessage: string | null;
    }>;
    reconciliationRuns: Array<{
      id: string;
      status: string;
      startedAt: Date | null;
      completedAt: Date | null;
      createdAt: Date;
      errorMessage: string | null;
    }>;
    webhookEvents: Array<{
      id: string;
      eventId: string | null;
      externalLeadId: string | null;
      status: string;
      errorMessage: string | null;
      createdAt: Date;
    }>;
    recoveryJobs: Array<{
      id: string;
      jobType: string;
      status: string;
      retryCount: number;
      updatedAt: Date;
      errorMessage: string | null;
    }>;
  };
}

export async function getMetaIntegrationHealthSnapshot(
  scope: MetaOwnershipScope
): Promise<MetaIntegrationHealthSnapshot> {
  const nowMs = Date.now();

  const connConditions =
    scope.ownershipType === "ahs"
      ? and(
          eq(adPlatformConnections.platform, "meta"),
          eq(adPlatformConnections.ownershipType, "ahs"),
          isNull(adPlatformConnections.customerId)
        )
      : and(
          eq(adPlatformConnections.platform, "meta"),
          eq(adPlatformConnections.ownershipType, "client"),
          eq(adPlatformConnections.customerId, scope.customerId!)
        );

  const [conn] = await db
    .select({
      id: adPlatformConnections.id,
      name: adPlatformConnections.name,
      status: adPlatformConnections.status,
      errorMessage: adPlatformConnections.errorMessage,
      tokenExpiresAt: adPlatformConnections.tokenExpiresAt,
      metadata: adPlatformConnections.metadata,
    })
    .from(adPlatformConnections)
    .where(connConditions)
    .limit(1);

  let connectedPagesCount = 0;
  let connectedAdAccountsCount = 0;

  if (conn) {
    const assetCounts = await db
      .select({
        assetType: adPlatformAccounts.assetType,
        total: count(),
      })
      .from(adPlatformAccounts)
      .where(
        and(
          eq(adPlatformAccounts.connectionId, conn.id),
          eq(adPlatformAccounts.platform, "meta"),
          eq(adPlatformAccounts.status, "connected")
        )
      )
      .groupBy(adPlatformAccounts.assetType);

    for (const row of assetCounts) {
      if (row.assetType === "page") connectedPagesCount = Number(row.total);
      if (row.assetType === "ad_account") connectedAdAccountsCount = Number(row.total);
    }
  }

  const connMeta = parseJsonObject(conn?.metadata ?? null);
  const requiresReauthorization =
    conn?.status === "expired" || connMeta.requiresReauthorization === true;
  const isRateLimited =
    typeof connMeta.rateLimitedUntil === "number" && connMeta.rateLimitedUntil > nowMs;
  const tokenExpiresInSeconds =
    conn?.tokenExpiresAt ? Math.floor((conn.tokenExpiresAt.getTime() - nowMs) / 1000) : null;

  let healthState:
    | "healthy"
    | "rate_limited"
    | "expired"
    | "permission_required"
    | "error"
    | "disconnected" = "disconnected";

  if (conn) {
    if (conn.status === "disconnected") {
      healthState = "disconnected";
    } else if (conn.status === "expired" || (tokenExpiresInSeconds !== null && tokenExpiresInSeconds <= 0)) {
      healthState = "expired";
    } else if (connMeta.errorCode === "META_PERMISSION_REVOKED" || requiresReauthorization) {
      healthState = "permission_required";
    } else if (conn.status === "error") {
      healthState = "error";
    } else if (isRateLimited) {
      healthState = "rate_limited";
    } else {
      healthState = "healthy";
    }
  }

  if (!conn) {
    return {
      connection: null,
      webhook: {
        totalEvents: 0,
        failedEvents: 0,
        lastEventAt: null,
      },
      sync: {
        lastMetadataSyncAt: null,
        lastMetadataSyncStatus: null,
        lastReconciliationAt: null,
        lastReconciliationStatus: null,
      },
      leads: {
        missingMetadataCount: 0,
        failedCount: 0,
        quarantinedCount: 0,
      },
      jobs: {
        countsByType: {},
        recentFailedJobs: [],
      },
      activity: {
        metadataSyncRuns: [],
        reconciliationRuns: [],
        webhookEvents: [],
        recoveryJobs: [],
      },
    };
  }

  const webhookTotals = await db
    .select({
      status: adWebhookEvents.status,
      total: count(),
    })
    .from(adWebhookEvents)
    .where(and(eq(adWebhookEvents.platform, "meta"), eq(adWebhookEvents.connectionId, conn.id)))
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
    .where(and(eq(adWebhookEvents.platform, "meta"), eq(adWebhookEvents.connectionId, conn.id)))
    .orderBy(desc(adWebhookEvents.createdAt))
    .limit(1);

  const jobConnectionFilter = sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') = ${conn.id}`;

  const [lastMetadataSync] = await db
    .select({
      status: adSyncJobs.status,
      completedAt: adSyncJobs.completedAt,
      startedAt: adSyncJobs.startedAt,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_SYNC_JOB_TYPE),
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
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_RECONCILIATION_JOB_TYPE),
        or(jobConnectionFilter, sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') IS NULL`)
      )
    )
    .orderBy(desc(adSyncJobs.createdAt))
    .limit(1);

  const [missingMetadataRow] = await db
    .select({ total: count() })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        eq(adIncomingLeads.connectionId, conn.id),
        or(isNull(adIncomingLeads.campaignId), isNull(adIncomingLeads.formId))
      )
    );

  const leadStatusCounts = await db
    .select({
      status: adIncomingLeads.status,
      total: count(),
    })
    .from(adIncomingLeads)
    .where(
      and(
        eq(adIncomingLeads.platform, "meta"),
        eq(adIncomingLeads.connectionId, conn.id),
        inArray(adIncomingLeads.status, ["failed", "quarantined"])
      )
    )
    .groupBy(adIncomingLeads.status);

  let failedCount = 0;
  let quarantinedCount = 0;
  for (const row of leadStatusCounts) {
    if (row.status === "failed") failedCount = Number(row.total);
    if (row.status === "quarantined") quarantinedCount = Number(row.total);
  }

  const jobGrouped = await db
    .select({
      jobType: adSyncJobs.jobType,
      status: adSyncJobs.status,
      total: count(),
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        jobConnectionFilter,
        inArray(adSyncJobs.jobType, [
          META_LEAD_RETRIEVAL_JOB_TYPE,
          META_LEAD_PROCESSING_JOB_TYPE,
          META_SYNC_JOB_TYPE,
          META_RECONCILIATION_JOB_TYPE,
        ])
      )
    )
    .groupBy(adSyncJobs.jobType, adSyncJobs.status);

  const countsByType: Record<string, Record<string, number>> = {};
  for (const row of jobGrouped) {
    if (!countsByType[row.jobType]) {
      countsByType[row.jobType] = {};
    }
    countsByType[row.jobType][row.status] = Number(row.total);
  }

  const recentFailedRows = await db
    .select({
      id: adSyncJobs.id,
      jobType: adSyncJobs.jobType,
      retryCount: adSyncJobs.retryCount,
      errorMessage: adSyncJobs.errorMessage,
      metadata: adSyncJobs.metadata,
      updatedAt: adSyncJobs.updatedAt,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.status, "failed"),
        jobConnectionFilter
      )
    )
    .orderBy(desc(adSyncJobs.updatedAt))
    .limit(15);

  const recentFailedJobs = recentFailedRows.map((row) => {
    const meta = parseJsonObject(row.metadata);
    return {
      id: row.id,
      jobType: row.jobType,
      retryCount: row.retryCount,
      errorMessage: row.errorMessage,
      lastErrorCode: typeof meta.lastErrorCode === "string" ? meta.lastErrorCode : null,
      updatedAt: row.updatedAt,
    };
  });

  const [
    metadataSyncRunsResult,
    reconciliationRunsResult,
    webhookEventsResult,
    recoveryJobsResult,
  ] = await Promise.allSettled([
    db
      .select({
        id: adSyncJobs.id,
        status: adSyncJobs.status,
        startedAt: adSyncJobs.startedAt,
        completedAt: adSyncJobs.completedAt,
        createdAt: adSyncJobs.createdAt,
        errorMessage: adSyncJobs.errorMessage,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_SYNC_JOB_TYPE),
          jobConnectionFilter
        )
      )
      .orderBy(desc(adSyncJobs.createdAt))
      .limit(15),
    db
      .select({
        id: adSyncJobs.id,
        status: adSyncJobs.status,
        startedAt: adSyncJobs.startedAt,
        completedAt: adSyncJobs.completedAt,
        createdAt: adSyncJobs.createdAt,
        errorMessage: adSyncJobs.errorMessage,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_RECONCILIATION_JOB_TYPE),
          or(jobConnectionFilter, sql`json_extract(${adSyncJobs.metadata}, '$.connectionId') IS NULL`)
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
      .where(and(eq(adWebhookEvents.platform, "meta"), eq(adWebhookEvents.connectionId, conn.id)))
      .orderBy(desc(adWebhookEvents.createdAt))
      .limit(15),
    db
      .select({
        id: adSyncJobs.id,
        jobType: adSyncJobs.jobType,
        status: adSyncJobs.status,
        retryCount: adSyncJobs.retryCount,
        updatedAt: adSyncJobs.updatedAt,
        errorMessage: adSyncJobs.errorMessage,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          jobConnectionFilter,
          or(gt(adSyncJobs.retryCount, 0), eq(adSyncJobs.status, "retrying"))
        )
      )
      .orderBy(desc(adSyncJobs.updatedAt))
      .limit(15),
  ]);

  return {
    connection: conn
      ? {
          id: conn.id,
          name: conn.name,
          status: conn.status,
          healthState,
          errorMessage: conn.errorMessage,
          requiresReauthorization,
          tokenExpiresAt: conn.tokenExpiresAt,
          tokenExpiresInSeconds,
          connectedPagesCount,
          connectedAdAccountsCount,
        }
      : null,
    webhook: {
      totalEvents,
      failedEvents,
      lastEventAt: lastWebhook?.createdAt ?? null,
    },
    sync: {
      lastMetadataSyncAt: lastMetadataSync?.completedAt ?? lastMetadataSync?.startedAt ?? null,
      lastMetadataSyncStatus: lastMetadataSync?.status ?? null,
      lastReconciliationAt:
        lastReconciliation?.completedAt ?? lastReconciliation?.startedAt ?? null,
      lastReconciliationStatus: lastReconciliation?.status ?? null,
    },
    leads: {
      missingMetadataCount: Number(missingMetadataRow?.total ?? 0),
      failedCount,
      quarantinedCount,
    },
    jobs: {
      countsByType,
      recentFailedJobs,
    },
    activity: {
      metadataSyncRuns:
        metadataSyncRunsResult.status === "fulfilled" ? metadataSyncRunsResult.value : [],
      reconciliationRuns:
        reconciliationRunsResult.status === "fulfilled" ? reconciliationRunsResult.value : [],
      webhookEvents: webhookEventsResult.status === "fulfilled" ? webhookEventsResult.value : [],
      recoveryJobs: recoveryJobsResult.status === "fulfilled" ? recoveryJobsResult.value : [],
    },
  };
}
