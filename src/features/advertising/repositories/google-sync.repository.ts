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
  adPlatformConnections,
  adSyncJobs,
  adSyncLogs,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { GOOGLE_SYNC_JOB_TYPE } from "../constants/google.constants";
import { formatGoogleCustomerId } from "../schemas/google-discovery.schema";
import { googleConnectionMetadataSchema } from "../schemas/google-oauth.schema";
import {
  convertMicrosToPaiseIfInr,
  type NormalizedGoogleAd,
  type NormalizedGoogleAdGroup,
  type NormalizedGoogleCampaign,
  type NormalizedGoogleCampaignLeadFormLink,
  type NormalizedGoogleCustomerLeadFormLink,
  type NormalizedGoogleLeadFormAsset,
} from "../schemas/google-sync.schema";
import { parseGoogleAccountMetadataSafe } from "./google-account.repository";
import { mergeJsonMetadata } from "./google-connection.repository";

export interface ConnectedGoogleSyncTarget {
  id: string;
  externalAccountId: string;
  externalBusinessId: string | null;
  businessName: string | null;
  name: string;
  currency: string;
  timezone: string;
  metadata: string | null;
}

export async function findConnectedGoogleSyncTargets(
  connectionId: string
): Promise<ConnectedGoogleSyncTarget[]> {
  return await db
    .select({
      id: adPlatformAccounts.id,
      externalAccountId: adPlatformAccounts.externalAccountId,
      externalBusinessId: adPlatformAccounts.externalBusinessId,
      businessName: adPlatformAccounts.businessName,
      name: adPlatformAccounts.name,
      currency: adPlatformAccounts.currency,
      timezone: adPlatformAccounts.timezone,
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.assetType, "ad_account"),
        inArray(adPlatformAccounts.status, ["connected", "active"])
      )
    )
    .orderBy(adPlatformAccounts.name);
}

export async function updateGoogleSyncAccountAccessibility(input: {
  accountId: string;
  connectionId: string;
  accessibilityError: string | null;
  syncedAt?: number;
}): Promise<void> {
  const [account] = await db
    .select({ id: adPlatformAccounts.id, metadata: adPlatformAccounts.metadata })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.id, input.accountId),
        eq(adPlatformAccounts.connectionId, input.connectionId),
        eq(adPlatformAccounts.platform, "google")
      )
    )
    .limit(1);

  if (!account) return;

  const patch: Record<string, unknown> = {
    accessibilityError: input.accessibilityError,
  };
  if (input.syncedAt !== undefined) {
    patch.lastSyncedAt = input.syncedAt;
  }

  await db
    .update(adPlatformAccounts)
    .set({
      metadata: mergeJsonMetadata(account.metadata, patch),
      updatedAt: new Date(),
    })
    .where(eq(adPlatformAccounts.id, account.id));
}

export async function acquireGoogleSyncJobLock(input: {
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
          eq(adSyncJobs.platform, "google"),
          eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE),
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
          "A Google Ads metadata synchronization is already in progress. Please wait for it to finish.",
          409,
          "GOOGLE_SYNC_IN_PROGRESS"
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
        message: "Stale running Google sync job lease expired and was recovered by a new sync request.",
        context: JSON.stringify({ recoveredByUserId: input.triggeredByUserId }),
        createdAt: now,
      });

      recoveredStaleLock = true;
    }

    const jobId = crypto.randomUUID();
    try {
      await tx.insert(adSyncJobs).values({
        id: jobId,
        platform: "google",
        jobType: GOOGLE_SYNC_JOB_TYPE,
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
        "A Google Ads metadata synchronization is already in progress. Please wait for it to finish.",
        409,
        "GOOGLE_SYNC_IN_PROGRESS"
      );
    }

    return { jobId, recoveredStaleLock };
  });
}

export async function renewGoogleSyncJobLease(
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

export async function appendGoogleSyncLog(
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

export async function finalizeGoogleSyncJob(input: {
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

export async function findLatestGoogleSyncJob() {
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
    .where(and(eq(adSyncJobs.platform, "google"), eq(adSyncJobs.jobType, GOOGLE_SYNC_JOB_TYPE)))
    .orderBy(desc(adSyncJobs.createdAt))
    .limit(1);

  if (!job) return null;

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

export async function archiveDisconnectedGoogleAssetsMetadata(
  connectionId: string
): Promise<void> {
  const now = new Date();
  const disconnectedAccounts = await db
    .select({ id: adPlatformAccounts.id })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.status, "disconnected")
      )
    );

  const accountIds = disconnectedAccounts.map((a) => a.id);
  if (accountIds.length === 0) return;

  await db.transaction(async (tx) => {
    await tx
      .update(adLeadForms)
      .set({ status: "ARCHIVED", updatedAt: now })
      .where(
        and(
          inArray(adLeadForms.accountId, accountIds),
          eq(adLeadForms.platform, "google"),
          sql`${adLeadForms.status} != 'ARCHIVED'`
        )
      );

    await tx
      .update(adCampaigns)
      .set({ status: "ARCHIVED", updatedAt: now })
      .where(
        and(
          inArray(adCampaigns.accountId, accountIds),
          eq(adCampaigns.platform, "google"),
          sql`${adCampaigns.status} != 'ARCHIVED'`
        )
      );

    const allCampIds = (
      await tx
        .select({ id: adCampaigns.id })
        .from(adCampaigns)
        .where(
          and(inArray(adCampaigns.accountId, accountIds), eq(adCampaigns.platform, "google"))
        )
    ).map((c) => c.id);

    if (allCampIds.length > 0) {
      await tx
        .update(adAdGroups)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(
          and(inArray(adAdGroups.campaignId, allCampIds), sql`${adAdGroups.status} != 'ARCHIVED'`)
        );

      const allGroupIds = (
        await tx
          .select({ id: adAdGroups.id })
          .from(adAdGroups)
          .where(inArray(adAdGroups.campaignId, allCampIds))
      ).map((g) => g.id);

      if (allGroupIds.length > 0) {
        await tx
          .update(adAds)
          .set({ status: "ARCHIVED", updatedAt: now })
          .where(
            and(inArray(adAds.adGroupId, allGroupIds), sql`${adAds.status} != 'ARCHIVED'`)
          );
      }
    }
  });
}

export interface UpsertGoogleAccountHierarchyInput {
  accountId: string;
  accountCurrency: string;
  campaigns: NormalizedGoogleCampaign[];
  adGroups: NormalizedGoogleAdGroup[];
  ads: NormalizedGoogleAd[];
  leadFormAssets: NormalizedGoogleLeadFormAsset[];
  campaignLeadFormLinks: NormalizedGoogleCampaignLeadFormLink[];
  customerLeadFormLinks: NormalizedGoogleCustomerLeadFormLink[];
  completeFlags: {
    campaignsComplete: boolean;
    adGroupsComplete: boolean;
    adsComplete: boolean;
    leadFormsComplete: boolean;
  };
}

export interface UpsertGoogleAccountHierarchyResult {
  leadFormsUpserted: number;
  campaignsUpserted: number;
  adGroupsUpserted: number;
  adsUpserted: number;
  archivedLeadForms: number;
  archivedCampaigns: number;
  archivedAdGroups: number;
  archivedAds: number;
}

function resolveLeadFormAssetStatus(
  assetId: string,
  campaignLinks: NormalizedGoogleCampaignLeadFormLink[],
  customerLinks: NormalizedGoogleCustomerLeadFormLink[]
): string {
  const statuses = [
    ...campaignLinks.filter((l) => l.assetId === assetId).map((l) => l.status),
    ...customerLinks.filter((l) => l.assetId === assetId).map((l) => l.status),
  ];
  if (statuses.length === 0) return "ENABLED";
  if (statuses.includes("ENABLED")) return "ENABLED";
  if (statuses.includes("PAUSED")) return "PAUSED";
  return statuses[0] || "ENABLED";
}

function pickUnambiguousActiveFormIds(
  campaignExtId: string | null,
  campaignLinksByCampaign: Map<string, NormalizedGoogleCampaignLeadFormLink[]>,
  customerLinks: NormalizedGoogleCustomerLeadFormLink[]
): string[] {
  const campLinks = campaignExtId ? campaignLinksByCampaign.get(campaignExtId) ?? [] : [];
  if (campLinks.length > 0) {
    const enabledCamp = Array.from(
      new Set(campLinks.filter((l) => l.status === "ENABLED").map((l) => l.assetId))
    );
    if (enabledCamp.length > 0) return enabledCamp;
    return Array.from(new Set(campLinks.map((l) => l.assetId)));
  }

  if (customerLinks.length > 0) {
    const enabledCust = Array.from(
      new Set(customerLinks.filter((l) => l.status === "ENABLED").map((l) => l.assetId))
    );
    if (enabledCust.length > 0) return enabledCust;
    return Array.from(new Set(customerLinks.map((l) => l.assetId)));
  }

  return [];
}

/**
 * Atomically upserts Google Ads hierarchy (lead form assets, campaigns, ad groups, ads)
 * for a single child account and soft-archives missing resources only on complete fetches.
 */
export async function upsertGoogleAccountHierarchy(
  input: UpsertGoogleAccountHierarchyInput
): Promise<UpsertGoogleAccountHierarchyResult> {
  const now = new Date();
  let archivedLeadForms = 0;
  let archivedCampaigns = 0;
  let archivedAdGroups = 0;
  let archivedAds = 0;

  const activeCampaignLinks = input.campaignLeadFormLinks.filter(
    (l) => l.status !== "REMOVED"
  );
  const activeCustomerLinks = input.customerLeadFormLinks.filter(
    (l) => l.status !== "REMOVED"
  );

  const campaignLinksByCampaign = new Map<string, NormalizedGoogleCampaignLeadFormLink[]>();
  const campaignIdsByAsset = new Map<string, Set<string>>();

  for (const link of activeCampaignLinks) {
    const list = campaignLinksByCampaign.get(link.campaignId) ?? [];
    list.push(link);
    campaignLinksByCampaign.set(link.campaignId, list);

    const campSet = campaignIdsByAsset.get(link.assetId) ?? new Set<string>();
    campSet.add(link.campaignId);
    campaignIdsByAsset.set(link.assetId, campSet);
  }

  const customerAssetIdSet = new Set(activeCustomerLinks.map((l) => l.assetId));
  const assetById = new Map(input.leadFormAssets.map((a) => [a.id, a]));

  await db.transaction(async (tx) => {
    const formExtToInternal = new Map<string, string>();
    const campaignExtToInternal = new Map<string, string>();
    const adGroupExtToInternal = new Map<string, string>();
    const adGroupExtToCampaignExt = new Map<string, string>();

    for (const asset of input.leadFormAssets) {
      const formStatus = resolveLeadFormAssetStatus(
        asset.id,
        activeCampaignLinks,
        activeCustomerLinks
      );
      const linkedCampaignIds = Array.from(campaignIdsByAsset.get(asset.id) ?? []);
      const isCustomerLevel = customerAssetIdSet.has(asset.id);
      const formMetadata = JSON.stringify({
        resourceName: asset.resourceName,
        businessName: asset.businessName,
        headline: asset.headline,
        description: asset.description,
        callToActionType: asset.callToActionType,
        callToActionDescription: asset.callToActionDescription,
        privacyPolicyUrl: asset.privacyPolicyUrl,
        postSubmitHeadline: asset.postSubmitHeadline,
        postSubmitDescription: asset.postSubmitDescription,
        fields: asset.fields,
        customQuestions: asset.customQuestions,
        deliveryMethods: asset.deliveryMethods,
        linkedCampaignIds,
        isCustomerLevel,
      });

      const [row] = await tx
        .insert(adLeadForms)
        .values({
          id: crypto.randomUUID(),
          accountId: input.accountId,
          platform: "google",
          externalFormId: asset.id,
          name: asset.name,
          status: formStatus,
          locale: null,
          metadata: formMetadata,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adLeadForms.accountId, adLeadForms.platform, adLeadForms.externalFormId],
          targetWhere: isNotNull(adLeadForms.accountId),
          set: {
            name: asset.name,
            status: formStatus,
            metadata: formMetadata,
            updatedAt: now,
          },
        })
        .returning({ id: adLeadForms.id });

      if (row) {
        formExtToInternal.set(asset.id, row.id);
      }
    }

    // Ensure lookup covers existing DB forms if lead forms fetch had no items or was skipped
    if (formExtToInternal.size === 0 && input.ads.length > 0) {
      const existingForms = await tx
        .select({ id: adLeadForms.id, externalFormId: adLeadForms.externalFormId })
        .from(adLeadForms)
        .where(
          and(eq(adLeadForms.accountId, input.accountId), eq(adLeadForms.platform, "google"))
        );
      for (const f of existingForms) {
        formExtToInternal.set(f.externalFormId, f.id);
      }
    }

    const customerLeadFormIds = Array.from(customerAssetIdSet);

    for (const camp of input.campaigns) {
      const campLinks = campaignLinksByCampaign.get(camp.id) ?? [];
      const linkedLeadFormIds = Array.from(new Set(campLinks.map((l) => l.assetId)));
      const linkedLeadFormResourceNames = linkedLeadFormIds
        .map((id) => assetById.get(id)?.resourceName ?? null)
        .filter((rn): rn is string => rn !== null);

      const dailyBudgetPaise = convertMicrosToPaiseIfInr(
        camp.amountMicros,
        input.accountCurrency
      );
      const lifetimeBudgetPaise = convertMicrosToPaiseIfInr(
        camp.totalAmountMicros,
        input.accountCurrency
      );

      const campMetadata = JSON.stringify({
        resourceName: camp.resourceName,
        advertisingChannelType: camp.advertisingChannelType,
        advertisingChannelSubType: camp.advertisingChannelSubType,
        primaryStatus: camp.primaryStatus,
        budgetId: camp.budgetId,
        budgetResourceName: camp.budgetResourceName,
        amountMicros: camp.amountMicros,
        totalAmountMicros: camp.totalAmountMicros,
        budgetPeriod: camp.budgetPeriod,
        currencyCode: input.accountCurrency,
        linkedLeadFormIds,
        linkedLeadFormResourceNames,
        customerLeadFormIds,
      });

      const [row] = await tx
        .insert(adCampaigns)
        .values({
          id: crypto.randomUUID(),
          accountId: input.accountId,
          platform: "google",
          externalCampaignId: camp.id,
          name: camp.name,
          status: camp.status,
          effectiveStatus: camp.primaryStatus,
          objective: camp.advertisingChannelType,
          dailyBudgetPaise,
          lifetimeBudgetPaise,
          startTime: camp.startTime,
          stopTime: camp.stopTime,
          metadata: campMetadata,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adCampaigns.accountId, adCampaigns.platform, adCampaigns.externalCampaignId],
          targetWhere: isNotNull(adCampaigns.accountId),
          set: {
            name: camp.name,
            status: camp.status,
            effectiveStatus: camp.primaryStatus,
            objective: camp.advertisingChannelType,
            dailyBudgetPaise,
            lifetimeBudgetPaise,
            startTime: camp.startTime,
            stopTime: camp.stopTime,
            metadata: campMetadata,
            updatedAt: now,
          },
        })
        .returning({ id: adCampaigns.id });

      if (row) {
        campaignExtToInternal.set(camp.id, row.id);
      }
    }

    if (campaignExtToInternal.size === 0 && input.adGroups.length > 0) {
      const existingCamps = await tx
        .select({ id: adCampaigns.id, externalCampaignId: adCampaigns.externalCampaignId })
        .from(adCampaigns)
        .where(
          and(eq(adCampaigns.accountId, input.accountId), eq(adCampaigns.platform, "google"))
        );
      for (const c of existingCamps) {
        campaignExtToInternal.set(c.externalCampaignId, c.id);
      }
    }

    for (const group of input.adGroups) {
      const internalCampaignId = campaignExtToInternal.get(group.campaignId);
      if (!internalCampaignId) continue;

      const groupMetadata = JSON.stringify({
        resourceName: group.resourceName,
        externalAdGroupId: group.id,
        type: group.type,
        primaryStatus: group.primaryStatus,
        campaignResourceName: group.campaignResourceName,
      });

      const [row] = await tx
        .insert(adAdGroups)
        .values({
          id: crypto.randomUUID(),
          campaignId: internalCampaignId,
          externalAdGroupId: group.id,
          name: group.name,
          status: group.status,
          effectiveStatus: group.primaryStatus,
          metadata: groupMetadata,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adAdGroups.campaignId, adAdGroups.externalAdGroupId],
          set: {
            name: group.name,
            status: group.status,
            effectiveStatus: group.primaryStatus,
            metadata: groupMetadata,
            updatedAt: now,
          },
        })
        .returning({ id: adAdGroups.id });

      if (row) {
        adGroupExtToInternal.set(group.id, row.id);
        adGroupExtToCampaignExt.set(group.id, group.campaignId);
      }
    }

    if (adGroupExtToInternal.size === 0 && input.ads.length > 0 && campaignExtToInternal.size > 0) {
      const campExternalByInternal = new Map<string, string>();
      for (const [extId, intId] of campaignExtToInternal.entries()) {
        campExternalByInternal.set(intId, extId);
      }

      const existingGroups = await tx
        .select({
          id: adAdGroups.id,
          externalAdGroupId: adAdGroups.externalAdGroupId,
          campaignId: adAdGroups.campaignId,
        })
        .from(adAdGroups)
        .where(inArray(adAdGroups.campaignId, Array.from(campaignExtToInternal.values())));

      for (const g of existingGroups) {
        adGroupExtToInternal.set(g.externalAdGroupId, g.id);
        const extCamp = campExternalByInternal.get(g.campaignId);
        if (extCamp) {
          adGroupExtToCampaignExt.set(g.externalAdGroupId, extCamp);
        }
      }
    }

    for (const ad of input.ads) {
      const internalAdGroupId = adGroupExtToInternal.get(ad.adGroupId);
      if (!internalAdGroupId) continue;

      const campaignExtId = ad.campaignId ?? adGroupExtToCampaignExt.get(ad.adGroupId) ?? null;
      const candidateFormIds = pickUnambiguousActiveFormIds(
        campaignExtId,
        campaignLinksByCampaign,
        activeCustomerLinks
      );

      // Populate ad_ads.leadFormId only when a single unambiguous active LEAD_FORM link exists.
      const resolvedExternalFormId =
        candidateFormIds.length === 1 ? candidateFormIds[0] : null;
      const internalLeadFormId = resolvedExternalFormId
        ? formExtToInternal.get(resolvedExternalFormId) ?? null
        : null;

      const adMetadata = JSON.stringify({
        adGroupAdResourceName: ad.adGroupAdResourceName,
        adResourceName: ad.adResourceName,
        adType: ad.adType,
        explicitName: ad.explicitName,
        primaryStatus: ad.primaryStatus,
        finalUrls: ad.finalUrls,
        externalFormId: resolvedExternalFormId,
      });

      await tx
        .insert(adAds)
        .values({
          id: crypto.randomUUID(),
          adGroupId: internalAdGroupId,
          leadFormId: internalLeadFormId,
          externalAdId: ad.id,
          name: ad.name,
          status: ad.status,
          effectiveStatus: ad.primaryStatus,
          metadata: adMetadata,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [adAds.adGroupId, adAds.externalAdId],
          set: {
            leadFormId: internalLeadFormId,
            name: ad.name,
            status: ad.status,
            effectiveStatus: ad.primaryStatus,
            metadata: adMetadata,
            updatedAt: now,
          },
        });
    }

    // Soft-archival strictly gated on complete, non-truncated fetches
    if (input.completeFlags.leadFormsComplete) {
      const fetchedFormIds = input.leadFormAssets.map((a) => a.id);
      const whereForm =
        fetchedFormIds.length > 0
          ? and(
              eq(adLeadForms.accountId, input.accountId),
              eq(adLeadForms.platform, "google"),
              notInArray(adLeadForms.externalFormId, fetchedFormIds),
              sql`${adLeadForms.status} != 'ARCHIVED'`
            )
          : and(
              eq(adLeadForms.accountId, input.accountId),
              eq(adLeadForms.platform, "google"),
              sql`${adLeadForms.status} != 'ARCHIVED'`
            );

      const res = await tx
        .update(adLeadForms)
        .set({ status: "ARCHIVED", updatedAt: now })
        .where(whereForm)
        .returning({ id: adLeadForms.id });
      archivedLeadForms = res.length;
    }

    if (input.completeFlags.campaignsComplete) {
      const fetchedCampIds = input.campaigns.map((c) => c.id);
      const whereCamp =
        fetchedCampIds.length > 0
          ? and(
              eq(adCampaigns.accountId, input.accountId),
              eq(adCampaigns.platform, "google"),
              notInArray(adCampaigns.externalCampaignId, fetchedCampIds),
              sql`${adCampaigns.status} != 'ARCHIVED'`
            )
          : and(
              eq(adCampaigns.accountId, input.accountId),
              eq(adCampaigns.platform, "google"),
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
        .where(and(eq(adCampaigns.accountId, input.accountId), eq(adCampaigns.platform, "google")))
    ).map((r) => r.id);

    if (
      input.completeFlags.campaignsComplete &&
      input.completeFlags.adGroupsComplete &&
      allAccountCampaignIds.length > 0
    ) {
      const fetchedGroupIds = input.adGroups.map((g) => g.id);
      const whereGroup =
        fetchedGroupIds.length > 0
          ? and(
              inArray(adAdGroups.campaignId, allAccountCampaignIds),
              notInArray(adAdGroups.externalAdGroupId, fetchedGroupIds),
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
      archivedAdGroups = res.length;
    }

    if (
      input.completeFlags.campaignsComplete &&
      input.completeFlags.adGroupsComplete &&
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
    leadFormsUpserted: input.leadFormAssets.length,
    campaignsUpserted: input.campaigns.length,
    adGroupsUpserted: input.adGroups.length,
    adsUpserted: input.ads.length,
    archivedLeadForms,
    archivedCampaigns,
    archivedAdGroups,
    archivedAds,
  };
}

export interface GoogleHierarchyAdDto {
  id: string;
  externalAdId: string;
  name: string;
  status: string;
  effectiveStatus: string | null;
  adType: string | null;
  resourceName: string | null;
  leadFormId: string | null;
  leadFormName: string | null;
  externalFormId: string | null;
  hasCustomAssignment: boolean;
  customAssignmentMethod: string | null;
}

export interface GoogleHierarchyAdGroupDto {
  id: string;
  externalAdGroupId: string;
  resourceName: string | null;
  name: string;
  status: string;
  effectiveStatus: string | null;
  type: string | null;
  ads: GoogleHierarchyAdDto[];
}

export interface GoogleHierarchyLeadFormDto {
  id: string;
  externalFormId: string;
  resourceName: string | null;
  name: string;
  status: string;
  businessName: string | null;
  headline: string | null;
  callToActionType: string | null;
  fieldCount: number;
  customQuestionCount: number;
  hasWebhook: boolean;
  linkedCampaignIds: string[];
  isCustomerLevel: boolean;
}

export interface GoogleHierarchyCampaignDto {
  id: string;
  externalCampaignId: string;
  resourceName: string | null;
  name: string;
  status: string;
  effectiveStatus: string | null;
  advertisingChannelType: string | null;
  dailyBudgetPaise: number | null;
  amountMicros: number | null;
  currencyCode: string;
  linkedLeadForms: Array<{ id: string; externalFormId: string; name: string }>;
  hasCustomAssignment: boolean;
  customAssignmentMethod: string | null;
  adGroups: GoogleHierarchyAdGroupDto[];
}

export interface GoogleHierarchyAccountDto {
  id: string;
  externalAccountId: string;
  formattedAccountId: string;
  name: string;
  currency: string;
  timezone: string;
  status: string;
  testAccount: boolean;
  accessibilityError: string | null;
  leadForms: GoogleHierarchyLeadFormDto[];
  campaigns: GoogleHierarchyCampaignDto[];
}

export interface GoogleAdvertisingHierarchyDto {
  mccCustomerId: string | null;
  mccDescriptiveName: string | null;
  accounts: GoogleHierarchyAccountDto[];
}

function parseJsonSafe(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function findGoogleAdvertisingHierarchy(
  connectionId: string
): Promise<GoogleAdvertisingHierarchyDto> {
  const [connection] = await db
    .select({ metadata: adPlatformConnections.metadata })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.id, connectionId))
    .limit(1);

  let mccCustomerId: string | null = null;
  let mccDescriptiveName: string | null = null;
  const parsedConnMeta = parseJsonSafe(connection?.metadata ?? null);
  if (parsedConnMeta) {
    const validated = googleConnectionMetadataSchema.safeParse(parsedConnMeta);
    if (validated.success) {
      mccCustomerId = validated.data.mccCustomerId;
      mccDescriptiveName = validated.data.mccDescriptiveName ?? null;
    }
  }

  const accounts = await db
    .select({
      id: adPlatformAccounts.id,
      externalAccountId: adPlatformAccounts.externalAccountId,
      externalBusinessId: adPlatformAccounts.externalBusinessId,
      businessName: adPlatformAccounts.businessName,
      name: adPlatformAccounts.name,
      currency: adPlatformAccounts.currency,
      timezone: adPlatformAccounts.timezone,
      status: adPlatformAccounts.status,
      metadata: adPlatformAccounts.metadata,
    })
    .from(adPlatformAccounts)
    .where(
      and(
        eq(adPlatformAccounts.connectionId, connectionId),
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.assetType, "ad_account")
      )
    )
    .orderBy(adPlatformAccounts.name);

  if (accounts.length === 0) {
    return { mccCustomerId, mccDescriptiveName, accounts: [] };
  }

  if (!mccCustomerId) {
    mccCustomerId = accounts.find((a) => a.externalBusinessId)?.externalBusinessId ?? null;
    mccDescriptiveName = accounts.find((a) => a.businessName)?.businessName ?? null;
  }

  const accountIds = accounts.map((a) => a.id);

  const [campaigns, leadForms, allAssignments] = await Promise.all([
    db
      .select()
      .from(adCampaigns)
      .where(and(inArray(adCampaigns.accountId, accountIds), eq(adCampaigns.platform, "google")))
      .orderBy(adCampaigns.name),
    db
      .select()
      .from(adLeadForms)
      .where(and(inArray(adLeadForms.accountId, accountIds), eq(adLeadForms.platform, "google")))
      .orderBy(adLeadForms.name),
    db
      .select({
        campaignId: adCampaignAssignments.campaignId,
        adId: adCampaignAssignments.adId,
        method: adCampaignAssignments.method,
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
  const formByAccountAndExt = new Map(
    leadForms
      .filter((f) => f.accountId !== null)
      .map((f) => [`${f.accountId}:${f.externalFormId}`, f])
  );

  const adsByGroupId = new Map<string, GoogleHierarchyAdDto[]>();
  for (const ad of ads) {
    const linkedForm = ad.leadFormId ? formById.get(ad.leadFormId) : undefined;
    const adMeta = parseJsonSafe(ad.metadata);
    const externalFormId =
      linkedForm?.externalFormId ??
      (typeof adMeta?.externalFormId === "string" ? adMeta.externalFormId : null);

    const dto: GoogleHierarchyAdDto = {
      id: ad.id,
      externalAdId: ad.externalAdId,
      name: ad.name,
      status: ad.status,
      effectiveStatus: ad.effectiveStatus ?? null,
      adType: typeof adMeta?.adType === "string" ? adMeta.adType : null,
      resourceName:
        typeof adMeta?.adGroupAdResourceName === "string"
          ? adMeta.adGroupAdResourceName
          : null,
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

  const groupsByCampaignId = new Map<string, GoogleHierarchyAdGroupDto[]>();
  for (const group of adGroups) {
    const groupMeta = parseJsonSafe(group.metadata);
    const dto: GoogleHierarchyAdGroupDto = {
      id: group.id,
      externalAdGroupId: group.externalAdGroupId,
      resourceName: typeof groupMeta?.resourceName === "string" ? groupMeta.resourceName : null,
      name: group.name,
      status: group.status,
      effectiveStatus: group.effectiveStatus ?? null,
      type: typeof groupMeta?.type === "string" ? groupMeta.type : null,
      ads: adsByGroupId.get(group.id) ?? [],
    };
    const arr = groupsByCampaignId.get(group.campaignId) ?? [];
    arr.push(dto);
    groupsByCampaignId.set(group.campaignId, arr);
  }

  const accountCurrencyById = new Map(accounts.map((a) => [a.id, a.currency]));
  const campaignsByAccountId = new Map<string, GoogleHierarchyCampaignDto[]>();

  for (const camp of campaigns) {
    if (!camp.accountId) continue;
    const campMeta = parseJsonSafe(camp.metadata);
    const linkedFormExtIds = Array.isArray(campMeta?.linkedLeadFormIds)
      ? campMeta.linkedLeadFormIds.filter((v): v is string => typeof v === "string")
      : [];

    const linkedLeadForms = linkedFormExtIds
      .map((extId) => {
        const form = formByAccountAndExt.get(`${camp.accountId}:${extId}`);
        return form
          ? { id: form.id, externalFormId: form.externalFormId, name: form.name }
          : null;
      })
      .filter((v): v is { id: string; externalFormId: string; name: string } => v !== null);

    const dto: GoogleHierarchyCampaignDto = {
      id: camp.id,
      externalCampaignId: camp.externalCampaignId,
      resourceName: typeof campMeta?.resourceName === "string" ? campMeta.resourceName : null,
      name: camp.name,
      status: camp.status,
      effectiveStatus: camp.effectiveStatus ?? null,
      advertisingChannelType:
        typeof campMeta?.advertisingChannelType === "string"
          ? campMeta.advertisingChannelType
          : camp.objective ?? null,
      dailyBudgetPaise: camp.dailyBudgetPaise ?? null,
      amountMicros: typeof campMeta?.amountMicros === "number" ? campMeta.amountMicros : null,
      currencyCode:
        typeof campMeta?.currencyCode === "string"
          ? campMeta.currencyCode
          : accountCurrencyById.get(camp.accountId) ?? "INR",
      linkedLeadForms,
      hasCustomAssignment: campaignRuleMap.has(camp.id),
      customAssignmentMethod: campaignRuleMap.get(camp.id) ?? null,
      adGroups: groupsByCampaignId.get(camp.id) ?? [],
    };
    const arr = campaignsByAccountId.get(camp.accountId) ?? [];
    arr.push(dto);
    campaignsByAccountId.set(camp.accountId, arr);
  }

  const formsByAccountId = new Map<string, GoogleHierarchyLeadFormDto[]>();
  for (const form of leadForms) {
    if (!form.accountId) continue;
    const formMeta = parseJsonSafe(form.metadata);
    const deliveryMethods = Array.isArray(formMeta?.deliveryMethods)
      ? (formMeta.deliveryMethods as Array<{ hasWebhook?: boolean }>)
      : [];

    const dto: GoogleHierarchyLeadFormDto = {
      id: form.id,
      externalFormId: form.externalFormId,
      resourceName: typeof formMeta?.resourceName === "string" ? formMeta.resourceName : null,
      name: form.name,
      status: form.status,
      businessName: typeof formMeta?.businessName === "string" ? formMeta.businessName : null,
      headline: typeof formMeta?.headline === "string" ? formMeta.headline : null,
      callToActionType:
        typeof formMeta?.callToActionType === "string" ? formMeta.callToActionType : null,
      fieldCount: Array.isArray(formMeta?.fields) ? formMeta.fields.length : 0,
      customQuestionCount: Array.isArray(formMeta?.customQuestions)
        ? formMeta.customQuestions.length
        : 0,
      hasWebhook: deliveryMethods.some((m) => Boolean(m?.hasWebhook)),
      linkedCampaignIds: Array.isArray(formMeta?.linkedCampaignIds)
        ? formMeta.linkedCampaignIds.filter((v): v is string => typeof v === "string")
        : [],
      isCustomerLevel: Boolean(formMeta?.isCustomerLevel),
    };

    const arr = formsByAccountId.get(form.accountId) ?? [];
    arr.push(dto);
    formsByAccountId.set(form.accountId, arr);
  }

  const accountDtos: GoogleHierarchyAccountDto[] = [];
  for (const acc of accounts) {
    const accCampaigns = campaignsByAccountId.get(acc.id) ?? [];
    const accForms = formsByAccountId.get(acc.id) ?? [];
    const isConnected = acc.status === "connected" || acc.status === "active";

    if (!isConnected && accCampaigns.length === 0 && accForms.length === 0) {
      continue;
    }

    const parsedMeta = parseGoogleAccountMetadataSafe(acc.metadata);
    const rawMeta = parseJsonSafe(acc.metadata);
    const accessibilityError =
      parsedMeta?.accessibilityError ??
      (typeof rawMeta?.accessibilityError === "string" ? rawMeta.accessibilityError : null);

    accountDtos.push({
      id: acc.id,
      externalAccountId: acc.externalAccountId,
      formattedAccountId: formatGoogleCustomerId(acc.externalAccountId),
      name: acc.name,
      currency: acc.currency,
      timezone: acc.timezone,
      status: acc.status,
      testAccount: parsedMeta?.testAccount ?? false,
      accessibilityError,
      leadForms: accForms,
      campaigns: accCampaigns,
    });
  }

  return {
    mccCustomerId,
    mccDescriptiveName,
    accounts: accountDtos,
  };
}
