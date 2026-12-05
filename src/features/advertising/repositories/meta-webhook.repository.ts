import crypto from "crypto";
import { and, count, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformAccounts, adPlatformConnections, adSyncJobs, adWebhookEvents } from "@/db/schema";
import {
  META_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/meta.constants";
import {
  metaAssetMetadataSchema,
  type MetaAssetMetadata,
  type MetaPageWebhookSubscription,
} from "../schemas/meta-discovery.schema";
import {
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";

export interface MetaWebhookPageLookupRecord {
  id: string;
  connectionId: string;
  connectionStatus: "connected" | "disconnected" | "expired" | "error";
  ownershipType: "ahs" | "client";
  customerId: string | null;
  externalAccountId: string;
  name: string;
  status: string;
  accessToken: string | null;
  metadata: string | null;
}

export interface MetaWebhookActivitySummary {
  configured: boolean;
  subscribedPagesCount: number;
  connectedPagesCount: number;
  subscriptionCounts: {
    subscribed: number;
    notSubscribed: number;
    verificationFailed: number;
    error: number;
  };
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

export interface MetaPageSubscriptionStatusItem {
  accountId: string;
  pageExternalId: string;
  pageName: string;
  leadAdsEligible: boolean;
  subscription: MetaPageWebhookSubscription;
}

/**
 * Safely parses ad_platform_accounts.metadata JSON without throwing on legacy/malformed strings.
 */
export function parseMetaAssetMetadataSafe(rawMetadata: string | null): MetaAssetMetadata | null {
  if (!rawMetadata) return null;
  try {
    const parsed = metaAssetMetadataSchema.safeParse(JSON.parse(rawMetadata));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Merges a webhookSubscription update into existing ad_platform_accounts.metadata JSON
 * without overwriting Phase 2.3/2.4 metadata fields.
 */
export function mergeMetaPageWebhookMetadata(
  rawMetadata: string | null,
  subscription: MetaPageWebhookSubscription | undefined
): string {
  let baseObject: Record<string, unknown> = {};
  if (rawMetadata) {
    try {
      const parsedJson = JSON.parse(rawMetadata);
      if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
        baseObject = parsedJson as Record<string, unknown>;
      }
    } catch {
      baseObject = {};
    }
  }

  if (subscription === undefined) {
    const { webhookSubscription: _omitted, ...rest } = baseObject;
    void _omitted;
    return JSON.stringify(rest);
  }

  return JSON.stringify({
    ...baseObject,
    webhookSubscription: subscription,
  });
}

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

function buildConnectionScopeWhere(ownershipScope: MetaOwnershipScope) {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  if (scope.ownershipType === "ahs") {
    return and(
      eq(adPlatformConnections.platform, "meta"),
      eq(adPlatformConnections.ownershipType, "ahs"),
      isNull(adPlatformConnections.customerId)
    );
  }
  return and(
    eq(adPlatformConnections.platform, "meta"),
    eq(adPlatformConnections.ownershipType, "client"),
    eq(adPlatformConnections.customerId, scope.customerId)
  );
}

/**
 * Batch-fetches Meta Page records for webhook lookup by external Page IDs.
 */
export async function findMetaPagesByExternalIds(
  externalPageIds: string[]
): Promise<MetaWebhookPageLookupRecord[]> {
  if (externalPageIds.length === 0) return [];

  return await db
    .select({
      id: adPlatformAccounts.id,
      connectionId: adPlatformAccounts.connectionId,
      connectionStatus: adPlatformConnections.status,
      ownershipType: adPlatformConnections.ownershipType,
      customerId: adPlatformConnections.customerId,
      externalAccountId: adPlatformAccounts.externalAccountId,
      name: adPlatformAccounts.name,
      status: adPlatformAccounts.status,
      accessToken: adPlatformAccounts.accessToken,
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(
      and(
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.assetType, "page"),
        inArray(adPlatformAccounts.externalAccountId, externalPageIds)
      )
    );
}

/**
 * Fetches a single Meta Page record scoped by explicit ownership for subscription management.
 */
export async function findScopedMetaPageByExternalId(
  ownershipScope: MetaOwnershipScope,
  pageExternalId: string
): Promise<MetaWebhookPageLookupRecord | null> {
  const scopeWhere = buildConnectionScopeWhere(ownershipScope);

  const [row] = await db
    .select({
      id: adPlatformAccounts.id,
      connectionId: adPlatformAccounts.connectionId,
      connectionStatus: adPlatformConnections.status,
      ownershipType: adPlatformConnections.ownershipType,
      customerId: adPlatformConnections.customerId,
      externalAccountId: adPlatformAccounts.externalAccountId,
      name: adPlatformAccounts.name,
      status: adPlatformAccounts.status,
      accessToken: adPlatformAccounts.accessToken,
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(
      and(
        scopeWhere,
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.assetType, "page"),
        eq(adPlatformAccounts.externalAccountId, pageExternalId)
      )
    )
    .limit(1);

  return row ?? null;
}

export interface PersistLeadgenWebhookInput {
  connectionId: string;
  accountId: string;
  eventId: string;
  idempotencyKey: string;
  externalLeadId: string;
  payloadJson: string;
  jobMetadataJson: string;
}

export interface PersistLeadgenWebhookResult {
  outcome: "created" | "promoted" | "duplicate";
  webhookEventId: string;
  syncJobId: string | null;
}

/**
 * Atomically persists a valid leadgen webhook event and enqueues a pending retrieval job.
 * Promotes a previously 'ignored' event for the same eventId if the Page was later reconnected,
 * while preventing duplicate events or jobs for active/already-queued deliveries.
 */
export async function persistLeadgenWebhookAndEnqueueJob(
  input: PersistLeadgenWebhookInput
): Promise<PersistLeadgenWebhookResult> {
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
          eq(adWebhookEvents.platform, "meta"),
          eq(adWebhookEvents.eventId, input.eventId)
        )
      )
      .limit(1);

    const upsertedEvents = await tx
      .insert(adWebhookEvents)
      .values({
        id: candidateEventId,
        platform: "meta",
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
                eq(adWebhookEvents.platform, "meta"),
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
        platform: "meta",
        jobType: META_LEAD_RETRIEVAL_JOB_TYPE,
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

export interface PersistIgnoredWebhookInput {
  connectionId: string | null;
  accountId: string | null;
  eventId: string;
  externalLeadId: string | null;
  payloadJson: string;
  reason: string;
}

/**
 * Persists a validly signed but unsupported/unprocessable webhook event with status 'ignored'.
 * Never overwrites an already-queued/processed event on conflict.
 */
export async function persistIgnoredWebhookEvent(
  input: PersistIgnoredWebhookInput
): Promise<{ inserted: boolean; webhookEventId: string | null }> {
  const now = new Date();
  const inserted = await withSqliteBusyRetry(() =>
    db
      .insert(adWebhookEvents)
      .values({
        id: crypto.randomUUID(),
        platform: "meta",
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
 * Atomically merges webhookSubscription status into ad_platform_accounts.metadata.
 */
export async function updateMetaPageWebhookSubscriptionMetadata(
  accountId: string,
  subscription: MetaPageWebhookSubscription
): Promise<void> {
  const now = new Date();
  await withSqliteBusyRetry(() =>
    db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ metadata: adPlatformAccounts.metadata })
        .from(adPlatformAccounts)
        .where(eq(adPlatformAccounts.id, accountId))
        .limit(1);

      if (!existing) return;

      const mergedMetadata = mergeMetaPageWebhookMetadata(existing.metadata, subscription);

      await tx
        .update(adPlatformAccounts)
        .set({
          metadata: mergedMetadata,
          updatedAt: now,
        })
        .where(eq(adPlatformAccounts.id, accountId));
    })
  );
}

/**
 * Lists connected Meta Pages and their persisted webhook subscription state.
 */
export async function findConnectedMetaPageSubscriptions(
  ownershipScope: MetaOwnershipScope
): Promise<MetaPageSubscriptionStatusItem[]> {
  const scopeWhere = buildConnectionScopeWhere(ownershipScope);

  const rows = await db
    .select({
      accountId: adPlatformAccounts.id,
      pageExternalId: adPlatformAccounts.externalAccountId,
      pageName: adPlatformAccounts.name,
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .innerJoin(
      adPlatformConnections,
      eq(adPlatformAccounts.connectionId, adPlatformConnections.id)
    )
    .where(
      and(
        scopeWhere,
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.assetType, "page"),
        eq(adPlatformAccounts.status, "connected")
      )
    )
    .orderBy(adPlatformAccounts.name);

  return rows.map((row) => {
    const parsed = parseMetaAssetMetadataSafe(row.metadata);
    return {
      accountId: row.accountId,
      pageExternalId: row.pageExternalId,
      pageName: row.pageName,
      leadAdsEligible: Boolean(parsed?.leadAdsEligible),
      subscription: parsed?.webhookSubscription ?? {
        status: "not_subscribed",
        subscribedFields: [],
        checkedAt: null,
        errorMessage: null,
      },
    };
  });
}

/**
 * Aggregates compact webhook subscription and event activity metrics for UI cards.
 */
export async function getMetaWebhookStatusSummary(
  ownershipScope: MetaOwnershipScope,
  configured: boolean
): Promise<MetaWebhookActivitySummary> {
  const pages = await findConnectedMetaPageSubscriptions(ownershipScope);

  const subscriptionCounts = {
    subscribed: 0,
    notSubscribed: 0,
    verificationFailed: 0,
    error: 0,
  };

  for (const page of pages) {
    switch (page.subscription.status) {
      case "subscribed":
        subscriptionCounts.subscribed += 1;
        break;
      case "verification_failed":
        subscriptionCounts.verificationFailed += 1;
        break;
      case "error":
        subscriptionCounts.error += 1;
        break;
      default:
        subscriptionCounts.notSubscribed += 1;
        break;
    }
  }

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
    .where(eq(adWebhookEvents.platform, "meta"));

  const [jobStats] = await db
    .select({
      pendingCount: sql<number>`sum(case when ${adSyncJobs.status} in ('pending', 'retrying') then 1 else 0 end)`,
    })
    .from(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE)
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
    subscribedPagesCount: subscriptionCounts.subscribed,
    connectedPagesCount: pages.length,
    subscriptionCounts,
    eventCounts: {
      queued: Number(eventStats?.queued ?? 0),
      ignored: Number(eventStats?.ignored ?? 0),
      processed: Number(eventStats?.processed ?? 0),
      failed: Number(eventStats?.failed ?? 0),
      total: Number(eventStats?.total ?? 0),
    },
    pendingJobsCount: Number(jobStats?.pendingCount ?? 0),
    lastEventAt: lastEventAt && !Number.isNaN(lastEventAt.getTime()) ? lastEventAt : null,
  };
}

/**
 * Lists latest Meta webhook event summaries (without exposing raw secrets/tokens) for diagnostics.
 */
export async function findRecentMetaWebhookEvents(limit = 5) {
  return await db
    .select({
      id: adWebhookEvents.id,
      eventId: adWebhookEvents.eventId,
      externalLeadId: adWebhookEvents.externalLeadId,
      status: adWebhookEvents.status,
      errorMessage: adWebhookEvents.errorMessage,
      createdAt: adWebhookEvents.createdAt,
    })
    .from(adWebhookEvents)
    .where(eq(adWebhookEvents.platform, "meta"))
    .orderBy(desc(adWebhookEvents.createdAt))
    .limit(limit);
}
