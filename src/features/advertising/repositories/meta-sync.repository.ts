import crypto from "crypto";
import { and, desc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adAdGroups,
  adAds,
  adCampaignAssignments,
  adCampaigns,
  adLeadForms,
  adPlatformAccounts,
  adSyncJobs,
  adSyncLogs,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { META_SYNC_JOB_TYPE } from "../constants/meta.constants";
import {
  extractExternalLeadFormId,
  type MetaGraphAd,
  type MetaGraphAdSet,
  type MetaGraphCampaign,
  type MetaGraphLeadForm,
} from "../schemas/meta-sync.schema";

export interface ConnectedMetaPageSyncTarget {
  id: string;
  externalAccountId: string;
  name: string;
  externalBusinessId: string | null;
  businessName: string | null;
  encryptedAccessToken: string | null;
}

export interface ConnectedMetaAdAccountSyncTarget {
  id: string;
  externalAccountId: string;
  name: string;
  externalBusinessId: string | null;
  businessName: string | null;
}

export async function findConnectedMetaSyncTargets(connectionId: string): Promise<{
  pages: ConnectedMetaPageSyncTarget[];
  adAccounts: ConnectedMetaAdAccountSyncTarget[];
}> {
  const rows = await db
    .select({
      id: adPlatformAccounts.id,
      assetType: adPlatformAccounts.assetType,
      externalAccountId: adPlatformAccounts.externalAccountId,
      name: adPlatformAccounts.name,
      externalBusinessId: adPlatformAccounts.externalBusinessId,
      businessName: adPlatformAccounts.businessName,
      accessToken: adPlatformAccounts.accessToken,
    })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.status, "connected")
      )
    )
    .orderBy(adPlatformAccounts.name);

  const pages: ConnectedMetaPageSyncTarget[] = [];
  const adAccounts: ConnectedMetaAdAccountSyncTarget[] = [];

  for (const row of rows) {
    if (row.assetType === "page") {
      pages.push({
        id: row.id,
        externalAccountId: row.externalAccountId,
        name: row.name,
        externalBusinessId: row.externalBusinessId,
        businessName: row.businessName,
        encryptedAccessToken: row.accessToken,
      });
    } else {
      adAccounts.push({
        id: row.id,
        externalAccountId: row.externalAccountId,
        name: row.name,
        externalBusinessId: row.externalBusinessId,
        businessName: row.businessName,
      });
    }
  }

  return { pages, adAccounts };
}

export async function acquireMetaSyncJobLock(input: {
  connectionId: string;
  triggeredByUserId: string;
  lockOwnerId: string;
  leaseTtlMs: number;
}): Promise<{ jobId: string; recoveredStaleLock: boolean }> {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const leaseExpiresAt = new Date(nowMs + input.leaseTtlMs);

  return await db.transaction(async (tx) => {
    const existingRunning = await tx
      .select({
        id: adSyncJobs.id,
        leaseExpiresAt: adSyncJobs.leaseExpiresAt,
        startedAt: adSyncJobs.startedAt,
      })
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_SYNC_JOB_TYPE),
          eq(adSyncJobs.status, "running")
        )
      )
      .limit(1);

    let recoveredStaleLock = false;

    if (existingRunning.length > 0) {
      const active = existingRunning[0];
      const leaseMs = active.leaseExpiresAt?.getTime() ?? 0;
      const startedMs = active.startedAt?.getTime() ?? 0;
      const effectiveExpiry = leaseMs > 0 ? leaseMs : startedMs + input.leaseTtlMs;

      if (effectiveExpiry > nowMs) {
        throw new AppError(
          "A Meta metadata synchronization is already in progress. Please wait for it to finish.",
          409,
          "META_SYNC_IN_PROGRESS"
        );
      }

      await tx
        .update(adSyncJobs)
        .set({
          status: "failed",
          errorMessage: "Sync lock lease expired and was safely recovered.",
          completedAt: now,
          updatedAt: now,
        })
        .where(and(eq(adSyncJobs.id, active.id), eq(adSyncJobs.status, "running")));

      await tx.insert(adSyncLogs).values({
        id: crypto.randomUUID(),
        syncJobId: active.id,
        level: "warn",
        message: "Stale running sync job lease expired and was recovered by a new sync request.",
        context: JSON.stringify({ recoveredByUserId: input.triggeredByUserId }),
        createdAt: now,
      });

      recoveredStaleLock = true;
    }

    const jobId = crypto.randomUUID();
    try {
      await tx.insert(adSyncJobs).values({
        id: jobId,
        platform: "meta",
        jobType: META_SYNC_JOB_TYPE,
        status: "running",
        lockOwnerId: input.lockOwnerId,
        heartbeatAt: now,
        leaseExpiresAt,
        retryCount: 0,
        metadata: JSON.stringify({
          connectionId: input.connectionId,
          triggeredByUserId: input.triggeredByUserId,
          recoveredStaleLock,
        }),
        startedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    } catch {
      throw new AppError(
        "A Meta metadata synchronization is already in progress. Please wait for it to finish.",
        409,
        "META_SYNC_IN_PROGRESS"
      );
    }

    return { jobId, recoveredStaleLock };
  });
}

export async function renewMetaSyncJobLease(
  jobId: string,
  lockOwnerId: string,
  leaseTtlMs: number
): Promise<boolean> {
  const nowMs = Date.now();
  const updated = await db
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
    .returning({ id: adSyncJobs.id });

  return updated.length === 1;
}

export async function appendMetaSyncLog(
  syncJobId: string,
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>
): Promise<void> {
  await db.insert(adSyncLogs).values({
    id: crypto.randomUUID(),
    syncJobId,
    level,
    message,
    context: context ? JSON.stringify(context) : null,
    createdAt: new Date(),
  });
}

export async function finalizeMetaSyncJob(input: {
  jobId: string;
  lockOwnerId: string;
  status: "completed" | "failed";
  metadata: Record<string, unknown>;
  errorMessage?: string | null;
}): Promise<boolean> {
  const now = new Date();
  const updated = await db
    .update(adSyncJobs)
    .set({
      status: input.status,
      metadata: JSON.stringify(input.metadata),
      errorMessage: input.errorMessage ?? null,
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

  return updated.length === 1;
}

export async function findLatestMetaSyncJob() {
  const [job] = await db
    .select({
      id: adSyncJobs.id,
      status: adSyncJobs.status,
      errorMessage: adSyncJobs.errorMessage,
      metadata: adSyncJobs.metadata,
      startedAt: adSyncJobs.startedAt,
      completedAt: adSyncJobs.completedAt,
      createdAt: adSyncJobs.createdAt,
    })
    .from(adSyncJobs)
    .where(and(eq(adSyncJobs.platform, "meta"), eq(adSyncJobs.jobType, META_SYNC_JOB_TYPE)))
    .orderBy(desc(adSyncJobs.createdAt))
    .limit(1);

  if (!job) {
    return null;
  }

  const logs = await db
    .select({
      id: adSyncLogs.id,
      level: adSyncLogs.level,
      message: adSyncLogs.message,
      context: adSyncLogs.context,
      createdAt: adSyncLogs.createdAt,
    })
    .from(adSyncLogs)
    .where(eq(adSyncLogs.syncJobId, job.id))
    .orderBy(desc(adSyncLogs.createdAt))
    .limit(20);

  return { ...job, logs };
}

function parseMetaMoneyToPaise(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const parsed = typeof raw === "number" ? raw : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseMetaDate(raw: string | undefined): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function upsertLeadFormsForPage(
  pageAccountId: string,
  forms: MetaGraphLeadForm[],
  options: { completeSync: boolean }
): Promise<{ upsertedCount: number; archivedCount: number; externalToInternalId: Map<string, string> }> {
  const now = new Date();
  const externalToInternalId = new Map<string, string>();
  let archivedCount = 0;

  await db.transaction(async (tx) => {
    for (const form of forms) {
      const [row] = await tx
        .insert(adLeadForms)
        .values({
          id: crypto.randomUUID(),
          accountId: pageAccountId,
          platform: "meta",
          externalFormId: form.id,
          name: form.name,
          status: form.status || "ACTIVE",
          locale: form.locale ?? null,
          metadata: JSON.stringify({
            leadsCount: form.leads_count ?? null,
            questions: form.questions ?? [],
            createdTime: form.created_time ?? null,
          }),
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adLeadForms.accountId, adLeadForms.platform, adLeadForms.externalFormId],
          targetWhere: isNotNull(adLeadForms.accountId),
          set: {
            name: form.name,
            status: form.status || "ACTIVE",
            locale: form.locale ?? null,
            metadata: JSON.stringify({
              leadsCount: form.leads_count ?? null,
              questions: form.questions ?? [],
              createdTime: form.created_time ?? null,
            }),
            updatedAt: now,
          },
        })
        .returning({ id: adLeadForms.id });

      if (row) {
        externalToInternalId.set(form.id, row.id);
      }
    }

    if (options.completeSync) {
      const fetchedIds = forms.map((f) => f.id);
      const archiveWhere =
        fetchedIds.length > 0
          ? and(
              eq(adLeadForms.accountId, pageAccountId),
              eq(adLeadForms.platform, "meta"),
              notInArray(adLeadForms.externalFormId, fetchedIds),
              sql`${adLeadForms.status} != 'ARCHIVED'`
            )
          : and(
              eq(adLeadForms.accountId, pageAccountId),
              eq(adLeadForms.platform, "meta"),
              sql`${adLeadForms.status} != 'ARCHIVED'`
            );

      const archived = await tx
        .update(adLeadForms)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(archiveWhere)
        .returning({ id: adLeadForms.id });
      archivedCount = archived.length;
    }
  });

  return {
    upsertedCount: forms.length,
    archivedCount,
    externalToInternalId,
  };
}

export async function upsertAdAccountHierarchy(
  adAccountId: string,
  input: {
    campaigns: MetaGraphCampaign[];
    adSets: MetaGraphAdSet[];
    ads: MetaGraphAd[];
    externalFormIdToInternalId: Map<string, string>;
    completeFlags: {
      campaignsComplete: boolean;
      adSetsComplete: boolean;
      adsComplete: boolean;
    };
  }
): Promise<{
  campaignsUpserted: number;
  adSetsUpserted: number;
  adsUpserted: number;
  archivedCampaigns: number;
  archivedAdSets: number;
  archivedAds: number;
}> {
  const now = new Date();
  let archivedCampaigns = 0;
  let archivedAdSets = 0;
  let archivedAds = 0;

  await db.transaction(async (tx) => {
    const campaignExtToInternal = new Map<string, string>();
    const adSetExtToInternal = new Map<string, string>();

    for (const camp of input.campaigns) {
      const [row] = await tx
        .insert(adCampaigns)
        .values({
          id: crypto.randomUUID(),
          accountId: adAccountId,
          platform: "meta",
          externalCampaignId: camp.id,
          name: camp.name,
          status: camp.status || "ACTIVE",
          effectiveStatus: camp.effective_status ?? null,
          objective: camp.objective ?? null,
          dailyBudgetPaise: parseMetaMoneyToPaise(camp.daily_budget),
          lifetimeBudgetPaise: parseMetaMoneyToPaise(camp.lifetime_budget),
          startTime: parseMetaDate(camp.start_time),
          stopTime: parseMetaDate(camp.stop_time),
          metadata: JSON.stringify({
            effectiveStatus: camp.effective_status ?? null,
          }),
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adCampaigns.accountId, adCampaigns.platform, adCampaigns.externalCampaignId],
          targetWhere: isNotNull(adCampaigns.accountId),
          set: {
            name: camp.name,
            status: camp.status || "ACTIVE",
            effectiveStatus: camp.effective_status ?? null,
            objective: camp.objective ?? null,
            dailyBudgetPaise: parseMetaMoneyToPaise(camp.daily_budget),
            lifetimeBudgetPaise: parseMetaMoneyToPaise(camp.lifetime_budget),
            startTime: parseMetaDate(camp.start_time),
            stopTime: parseMetaDate(camp.stop_time),
            metadata: JSON.stringify({
              effectiveStatus: camp.effective_status ?? null,
            }),
            updatedAt: now,
          },
        })
        .returning({ id: adCampaigns.id });

      if (row) {
        campaignExtToInternal.set(camp.id, row.id);
      }
    }

    // If campaigns weren't all in memory (e.g. partial), ensure lookup covers existing DB campaigns
    if (campaignExtToInternal.size === 0 && input.adSets.length > 0) {
      const existingCamps = await tx
        .select({ id: adCampaigns.id, externalCampaignId: adCampaigns.externalCampaignId })
        .from(adCampaigns)
        .where(and(eq(adCampaigns.accountId, adAccountId), eq(adCampaigns.platform, "meta")));
      for (const c of existingCamps) {
        campaignExtToInternal.set(c.externalCampaignId, c.id);
      }
    }

    for (const adSet of input.adSets) {
      const internalCampaignId = campaignExtToInternal.get(adSet.campaign_id);
      if (!internalCampaignId) continue;

      const [row] = await tx
        .insert(adAdGroups)
        .values({
          id: crypto.randomUUID(),
          campaignId: internalCampaignId,
          externalAdGroupId: adSet.id,
          name: adSet.name,
          status: adSet.status || "ACTIVE",
          effectiveStatus: adSet.effective_status ?? null,
          metadata: JSON.stringify({
            optimizationGoal: adSet.optimization_goal ?? null,
            billingEvent: adSet.billing_event ?? null,
          }),
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adAdGroups.campaignId, adAdGroups.externalAdGroupId],
          set: {
            name: adSet.name,
            status: adSet.status || "ACTIVE",
            effectiveStatus: adSet.effective_status ?? null,
            metadata: JSON.stringify({
              optimizationGoal: adSet.optimization_goal ?? null,
              billingEvent: adSet.billing_event ?? null,
            }),
            updatedAt: now,
          },
        })
        .returning({ id: adAdGroups.id });

      if (row) {
        adSetExtToInternal.set(adSet.id, row.id);
      }
    }

    if (adSetExtToInternal.size === 0 && input.ads.length > 0 && campaignExtToInternal.size > 0) {
      const existingGroups = await tx
        .select({ id: adAdGroups.id, externalAdGroupId: adAdGroups.externalAdGroupId })
        .from(adAdGroups)
        .where(inArray(adAdGroups.campaignId, Array.from(campaignExtToInternal.values())));
      for (const g of existingGroups) {
        adSetExtToInternal.set(g.externalAdGroupId, g.id);
      }
    }

    for (const ad of input.ads) {
      const internalAdGroupId = adSetExtToInternal.get(ad.adset_id);
      if (!internalAdGroupId) continue;

      const externalFormId = extractExternalLeadFormId(ad);
      const internalLeadFormId = externalFormId
        ? input.externalFormIdToInternalId.get(externalFormId) ?? null
        : null;

      await tx
        .insert(adAds)
        .values({
          id: crypto.randomUUID(),
          adGroupId: internalAdGroupId,
          leadFormId: internalLeadFormId,
          externalAdId: ad.id,
          name: ad.name,
          status: ad.status || "ACTIVE",
          effectiveStatus: ad.effective_status ?? null,
          metadata: JSON.stringify({
            creativeId: ad.creative?.id ?? null,
            externalFormId,
          }),
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adAds.adGroupId, adAds.externalAdId],
          set: {
            leadFormId: internalLeadFormId,
            name: ad.name,
            status: ad.status || "ACTIVE",
            effectiveStatus: ad.effective_status ?? null,
            metadata: JSON.stringify({
              creativeId: ad.creative?.id ?? null,
              externalFormId,
            }),
            updatedAt: now,
          },
        });
    }

    // Soft-archival strictly gated on complete, non-truncated syncs
    if (input.completeFlags.campaignsComplete) {
      const fetchedCampIds = input.campaigns.map((c) => c.id);
      const whereCamp =
        fetchedCampIds.length > 0
          ? and(
              eq(adCampaigns.accountId, adAccountId),
              eq(adCampaigns.platform, "meta"),
              notInArray(adCampaigns.externalCampaignId, fetchedCampIds),
              sql`${adCampaigns.status} != 'ARCHIVED'`
            )
          : and(
              eq(adCampaigns.accountId, adAccountId),
              eq(adCampaigns.platform, "meta"),
              sql`${adCampaigns.status} != 'ARCHIVED'`
            );

      const res = await tx
        .update(adCampaigns)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(whereCamp)
        .returning({ id: adCampaigns.id });
      archivedCampaigns = res.length;
    }

    const allAccountCampaignIds = (
      await tx
        .select({ id: adCampaigns.id })
        .from(adCampaigns)
        .where(and(eq(adCampaigns.accountId, adAccountId), eq(adCampaigns.platform, "meta")))
    ).map((r) => r.id);

    if (
      input.completeFlags.campaignsComplete &&
      input.completeFlags.adSetsComplete &&
      allAccountCampaignIds.length > 0
    ) {
      const fetchedAdSetIds = input.adSets.map((g) => g.id);
      const whereGroup =
        fetchedAdSetIds.length > 0
          ? and(
              inArray(adAdGroups.campaignId, allAccountCampaignIds),
              notInArray(adAdGroups.externalAdGroupId, fetchedAdSetIds),
              sql`${adAdGroups.status} != 'ARCHIVED'`
            )
          : and(
              inArray(adAdGroups.campaignId, allAccountCampaignIds),
              sql`${adAdGroups.status} != 'ARCHIVED'`
            );

      const res = await tx
        .update(adAdGroups)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(whereGroup)
        .returning({ id: adAdGroups.id });
      archivedAdSets = res.length;
    }

    if (
      input.completeFlags.campaignsComplete &&
      input.completeFlags.adSetsComplete &&
      input.completeFlags.adsComplete &&
      allAccountCampaignIds.length > 0
    ) {
      const allGroupIds = (
        await tx
          .select({ id: adAdGroups.id })
          .from(adAdGroups)
          .where(inArray(adAdGroups.campaignId, allAccountCampaignIds))
      ).map((r) => r.id);

      if (allGroupIds.length > 0) {
        const fetchedAdIds = input.ads.map((a) => a.id);
        const whereAd =
          fetchedAdIds.length > 0
            ? and(
                inArray(adAds.adGroupId, allGroupIds),
                notInArray(adAds.externalAdId, fetchedAdIds),
                sql`${adAds.status} != 'ARCHIVED'`
              )
            : and(
                inArray(adAds.adGroupId, allGroupIds),
                sql`${adAds.status} != 'ARCHIVED'`
              );

        const res = await tx
          .update(adAds)
          .set({ status: "ARCHIVED", updatedAt: now })
          .where(whereAd)
          .returning({ id: adAds.id });
        archivedAds = res.length;
      }
    }
  });

  return {
    campaignsUpserted: input.campaigns.length,
    adSetsUpserted: input.adSets.length,
    adsUpserted: input.ads.length,
    archivedCampaigns,
    archivedAdSets,
    archivedAds,
  };
}

export async function archiveDisconnectedMetaAssetsMetadata(connectionId: string): Promise<void> {
  const now = new Date();
  const disconnectedAccounts = await db
    .select({ id: adPlatformAccounts.id, assetType: adPlatformAccounts.assetType })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.status, "disconnected")
      )
    );

  const pageIds = disconnectedAccounts.filter((a) => a.assetType === "page").map((a) => a.id);
  const adAccountIds = disconnectedAccounts
    .filter((a) => a.assetType === "ad_account")
    .map((a) => a.id);

  await db.transaction(async (tx) => {
    if (pageIds.length > 0) {
      await tx
        .update(adLeadForms)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(
          and(
            inArray(adLeadForms.accountId, pageIds),
            eq(adLeadForms.platform, "meta"),
            sql`${adLeadForms.status} != 'ARCHIVED'`
          )
        );
    }

    if (adAccountIds.length > 0) {
      const camps = await tx
        .update(adCampaigns)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(
          and(
            inArray(adCampaigns.accountId, adAccountIds),
            eq(adCampaigns.platform, "meta"),
            sql`${adCampaigns.status} != 'ARCHIVED'`
          )
        )
        .returning({ id: adCampaigns.id });

      const campIds = camps.map((c) => c.id);
      if (campIds.length > 0) {
        const groups = await tx
          .update(adAdGroups)
          .set({ status: "ARCHIVED", updatedAt: now })
          .where(
            and(
              inArray(adAdGroups.campaignId, campIds),
              sql`${adAdGroups.status} != 'ARCHIVED'`
            )
          )
          .returning({ id: adAdGroups.id });

        const groupIds = groups.map((g) => g.id);
        if (groupIds.length > 0) {
          await tx
            .update(adAds)
            .set({ status: "ARCHIVED", updatedAt: now })
            .where(
              and(inArray(adAds.adGroupId, groupIds), sql`${adAds.status} != 'ARCHIVED'`)
            );
        }
      }
    }
  });
}

export interface HierarchyAdDto {
  id: string;
  externalAdId: string;
  name: string;
  status: string;
  effectiveStatus: string | null;
  leadFormId: string | null;
  leadFormName: string | null;
  externalFormId: string | null;
  hasCustomAssignment: boolean;
  customAssignmentMethod: string | null;
}

export interface HierarchyAdSetDto {
  id: string;
  externalAdGroupId: string;
  name: string;
  status: string;
  effectiveStatus: string | null;
  ads: HierarchyAdDto[];
}

export interface HierarchyCampaignDto {
  id: string;
  externalCampaignId: string;
  name: string;
  status: string;
  effectiveStatus: string | null;
  objective: string | null;
  hasCustomAssignment: boolean;
  customAssignmentMethod: string | null;
  adSets: HierarchyAdSetDto[];
}

export interface HierarchyAdAccountDto {
  id: string;
  externalAccountId: string;
  name: string;
  currency: string;
  status: string;
  businessId: string | null;
  businessName: string | null;
  campaigns: HierarchyCampaignDto[];
}

export interface HierarchyLeadFormDto {
  id: string;
  externalFormId: string;
  name: string;
  status: string;
  locale: string | null;
}

export interface HierarchyPageDto {
  id: string;
  externalAccountId: string;
  name: string;
  status: string;
  businessId: string | null;
  businessName: string | null;
  leadForms: HierarchyLeadFormDto[];
}

export interface MetaAdvertisingHierarchyDto {
  businesses: Array<{ id: string; name: string }>;
  adAccounts: HierarchyAdAccountDto[];
  pages: HierarchyPageDto[];
}

export async function findMetaAdvertisingHierarchy(
  connectionId: string
): Promise<MetaAdvertisingHierarchyDto> {
  const accounts = await db
    .select({
      id: adPlatformAccounts.id,
      assetType: adPlatformAccounts.assetType,
      externalAccountId: adPlatformAccounts.externalAccountId,
      externalBusinessId: adPlatformAccounts.externalBusinessId,
      businessName: adPlatformAccounts.businessName,
      name: adPlatformAccounts.name,
      currency: adPlatformAccounts.currency,
      status: adPlatformAccounts.status,
    })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "meta")
      )
    )
    .orderBy(adPlatformAccounts.name);

  const accountIds = accounts.map((a) => a.id);
  if (accountIds.length === 0) {
    return { businesses: [], adAccounts: [], pages: [] };
  }

  const [campaigns, leadForms, allAssignments] = await Promise.all([
    db
      .select()
      .from(adCampaigns)
      .where(and(inArray(adCampaigns.accountId, accountIds), eq(adCampaigns.platform, "meta")))
      .orderBy(adCampaigns.name),
    db
      .select()
      .from(adLeadForms)
      .where(and(inArray(adLeadForms.accountId, accountIds), eq(adLeadForms.platform, "meta")))
      .orderBy(adLeadForms.name),
    db
      .select({
        campaignId: adCampaignAssignments.campaignId,
        adId: adCampaignAssignments.adId,
        method: adCampaignAssignments.method,
        isActive: adCampaignAssignments.isActive,
      })
      .from(adCampaignAssignments)
      .where(eq(adCampaignAssignments.isActive, true)),
  ]);

  const campaignIds = campaigns.map((c) => c.id);
  const adGroups =
    campaignIds.length > 0
      ? await db
          .select()
          .from(adAdGroups)
          .where(inArray(adAdGroups.campaignId, campaignIds))
          .orderBy(adAdGroups.name)
      : [];

  const adGroupIds = adGroups.map((g) => g.id);
  const ads =
    adGroupIds.length > 0
      ? await db
          .select()
          .from(adAds)
          .where(inArray(adAds.adGroupId, adGroupIds))
          .orderBy(adAds.name)
      : [];

  const campaignRuleMap = new Map<string, string>();
  const adRuleMap = new Map<string, string>();
  for (const r of allAssignments) {
    if (r.campaignId && !r.adId) {
      campaignRuleMap.set(r.campaignId, r.method);
    } else if (r.adId && !r.campaignId) {
      adRuleMap.set(r.adId, r.method);
    }
  }

  const formById = new Map(leadForms.map((f) => [f.id, f]));

  const adsByGroupId = new Map<string, HierarchyAdDto[]>();
  for (const ad of ads) {
    const linkedForm = ad.leadFormId ? formById.get(ad.leadFormId) : undefined;
    let externalFormId: string | null = linkedForm?.externalFormId ?? null;
    if (!externalFormId && ad.metadata) {
      try {
        const parsed = JSON.parse(ad.metadata) as { externalFormId?: string | null };
        externalFormId = parsed.externalFormId ?? null;
      } catch {}
    }

    const dto: HierarchyAdDto = {
      id: ad.id,
      externalAdId: ad.externalAdId,
      name: ad.name,
      status: ad.status,
      effectiveStatus: ad.effectiveStatus ?? null,
      leadFormId: ad.leadFormId ?? null,
      leadFormName: linkedForm?.name ?? null,
      externalFormId,
      hasCustomAssignment: adRuleMap.has(ad.id),
      customAssignmentMethod: adRuleMap.get(ad.id) ?? null,
    };
    const arr = adsByGroupId.get(ad.adGroupId) ?? [];
    arr.push(dto);
    adsByGroupId.set(ad.adGroupId, arr);
  }

  const groupsByCampaignId = new Map<string, HierarchyAdSetDto[]>();
  for (const group of adGroups) {
    const dto: HierarchyAdSetDto = {
      id: group.id,
      externalAdGroupId: group.externalAdGroupId,
      name: group.name,
      status: group.status,
      effectiveStatus: group.effectiveStatus ?? null,
      ads: adsByGroupId.get(group.id) ?? [],
    };
    const arr = groupsByCampaignId.get(group.campaignId) ?? [];
    arr.push(dto);
    groupsByCampaignId.set(group.campaignId, arr);
  }

  const campaignsByAccountId = new Map<string, HierarchyCampaignDto[]>();
  for (const camp of campaigns) {
    if (!camp.accountId) continue;
    const dto: HierarchyCampaignDto = {
      id: camp.id,
      externalCampaignId: camp.externalCampaignId,
      name: camp.name,
      status: camp.status,
      effectiveStatus: camp.effectiveStatus ?? null,
      objective: camp.objective ?? null,
      hasCustomAssignment: campaignRuleMap.has(camp.id),
      customAssignmentMethod: campaignRuleMap.get(camp.id) ?? null,
      adSets: groupsByCampaignId.get(camp.id) ?? [],
    };
    const arr = campaignsByAccountId.get(camp.accountId) ?? [];
    arr.push(dto);
    campaignsByAccountId.set(camp.accountId, arr);
  }

  const formsByPageId = new Map<string, HierarchyLeadFormDto[]>();
  for (const form of leadForms) {
    if (!form.accountId) continue;
    const dto: HierarchyLeadFormDto = {
      id: form.id,
      externalFormId: form.externalFormId,
      name: form.name,
      status: form.status,
      locale: form.locale ?? null,
    };
    const arr = formsByPageId.get(form.accountId) ?? [];
    arr.push(dto);
    formsByPageId.set(form.accountId, arr);
  }

  const businessMap = new Map<string, string>();
  const adAccountsDto: HierarchyAdAccountDto[] = [];
  const pagesDto: HierarchyPageDto[] = [];

  for (const acc of accounts) {
    if (acc.externalBusinessId && acc.businessName) {
      businessMap.set(acc.externalBusinessId, acc.businessName);
    }
    if (acc.assetType === "ad_account") {
      const accountCampaigns = campaignsByAccountId.get(acc.id) ?? [];
      if (acc.status === "connected" || accountCampaigns.length > 0) {
        adAccountsDto.push({
          id: acc.id,
          externalAccountId: acc.externalAccountId,
          name: acc.name,
          currency: acc.currency,
          status: acc.status,
          businessId: acc.externalBusinessId,
          businessName: acc.businessName,
          campaigns: accountCampaigns,
        });
      }
    } else {
      const pageForms = formsByPageId.get(acc.id) ?? [];
      if (acc.status === "connected" || pageForms.length > 0) {
        pagesDto.push({
          id: acc.id,
          externalAccountId: acc.externalAccountId,
          name: acc.name,
          status: acc.status,
          businessId: acc.externalBusinessId,
          businessName: acc.businessName,
          leadForms: pageForms,
        });
      }
    }
  }

  return {
    businesses: Array.from(businessMap.entries()).map(([id, name]) => ({ id, name })),
    adAccounts: adAccountsDto,
    pages: pagesDto,
  };
}
