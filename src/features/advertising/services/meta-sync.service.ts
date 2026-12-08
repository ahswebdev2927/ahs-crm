import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecret } from "../utils/encryption";
import {
  getMetaGraphApiVersion,
  META_AD_FIELDS,
  META_ADSET_FIELDS,
  META_CAMPAIGN_FIELDS,
  META_LEAD_FORM_FIELDS,
  META_SYNC_LEASE_TTL_MS,
  META_SYNC_MAX_PAGES,
  META_SYNC_PAGE_LIMIT,
} from "../constants/meta.constants";
import { fetchMetaGraphPaginated } from "../providers/meta/meta-graph.client";
import {
  metaConnectionMetadataSchema,
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import {
  metaGraphAdSchema,
  metaGraphAdSetSchema,
  metaGraphCampaignSchema,
  metaGraphLeadFormSchema,
  type MetaGraphAd,
  type MetaGraphAdSet,
  type MetaGraphCampaign,
} from "../schemas/meta-sync.schema";
import {
  findMetaConnection,
  markMetaConnectionHealthById,
  markMetaConnectionStatus,
} from "../repositories/meta-connection.repository";
import {
  acquireMetaSyncJobLock,
  appendMetaSyncLog,
  archiveDisconnectedMetaAssetsMetadata,
  finalizeMetaSyncJob,
  findConnectedMetaSyncTargets,
  findLatestMetaSyncJob,
  findMetaAdvertisingHierarchy,
  renewMetaSyncJobLease,
  upsertAdAccountHierarchy,
  upsertLeadFormsForPage,
  type MetaAdvertisingHierarchyDto,
} from "../repositories/meta-sync.repository";
import { getMetaOAuthConfig } from "./meta-oauth.service";
import { backfillMissingIncomingLeadLinks } from "../repositories/meta-recovery.repository";

export interface MetaSyncResult {
  jobId: string;
  status: "completed" | "failed";
  partialFailure: boolean;
  recoveredStaleLock: boolean;
  summary: {
    pagesProcessed: number;
    pagesFailed: number;
    adAccountsProcessed: number;
    adAccountsFailed: number;
    leadFormsUpserted: number;
    campaignsUpserted: number;
    adSetsUpserted: number;
    adsUpserted: number;
    archivedEntities: number;
  };
  warnings: string[];
}

export interface MetaSyncStatusDto {
  connectionStatus: "connected" | "disconnected" | "expired" | "error" | "missing";
  latestJob: {
    id: string;
    status: string;
    errorMessage: string | null;
    metadata: Record<string, unknown> | null;
    startedAt: Date | null;
    completedAt: Date | null;
    logs: Array<{
      id: string;
      level: string;
      message: string;
      createdAt: Date;
    }>;
  } | null;
}

function normalizeAdAccountPathId(externalAccountId: string): string {
  return externalAccountId.startsWith("act_")
    ? externalAccountId
    : `act_${externalAccountId}`;
}

export async function syncMetaMetadata(
  userId: string,
  ownershipScope: MetaOwnershipScope
): Promise<MetaSyncResult> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findMetaConnection(scope);

  if (!connection || connection.status !== "connected" || !connection.accessToken) {
    throw new AppError(
      "Meta Business account is not connected. Connect Meta first before syncing metadata.",
      400,
      "META_NOT_CONNECTED"
    );
  }

  let userAccessToken: string;
  try {
    userAccessToken = decryptSecret(connection.accessToken);
  } catch {
    throw new AppError(
      "Stored Meta credentials could not be decrypted. Please reconnect Meta.",
      500,
      "META_TOKEN_DECRYPT_FAILED"
    );
  }

  const config = getMetaOAuthConfig();
  const graphApiVersion = getMetaGraphApiVersion();

  let grantedScopes = new Set<string>();
  if (connection.metadata) {
    try {
      const parsed = metaConnectionMetadataSchema.safeParse(JSON.parse(connection.metadata));
      if (parsed.success) {
        grantedScopes = new Set(parsed.data.grantedScopes);
      }
    } catch {}
  }

  const lockOwnerId = crypto.randomUUID();
  const { jobId, recoveredStaleLock } = await acquireMetaSyncJobLock({
    connectionId: connection.id,
    triggeredByUserId: userId,
    lockOwnerId,
    leaseTtlMs: META_SYNC_LEASE_TTL_MS,
  });

  const warnings: string[] = [];
  const summary = {
    pagesProcessed: 0,
    pagesFailed: 0,
    adAccountsProcessed: 0,
    adAccountsFailed: 0,
    leadFormsUpserted: 0,
    campaignsUpserted: 0,
    adSetsUpserted: 0,
    adsUpserted: 0,
    archivedEntities: 0,
  };

  try {
    const targets = await findConnectedMetaSyncTargets(connection.id);
    await appendMetaSyncLog(jobId, "info", "Started Meta metadata synchronization.", {
      pagesCount: targets.pages.length,
      adAccountsCount: targets.adAccounts.length,
      recoveredStaleLock,
    });

    await archiveDisconnectedMetaAssetsMetadata(connection.id);

    const externalFormIdToInternalId = new Map<string, string>();
    const canReadForms =
      grantedScopes.has("leads_retrieval") || grantedScopes.has("pages_manage_ads");

    if (targets.pages.length > 0 && !canReadForms) {
      const msg =
        "Skipped Lead Form sync: connection is missing leads_retrieval or pages_manage_ads scope.";
      warnings.push(msg);
      await appendMetaSyncLog(jobId, "warn", msg);
    }

    for (const page of targets.pages) {
      const stillOwns = await renewMetaSyncJobLease(
        jobId,
        lockOwnerId,
        META_SYNC_LEASE_TTL_MS
      );
      if (!stillOwns) {
        throw new AppError(
          "Sync job lock was lost due to lease expiration.",
          409,
          "META_SYNC_LOCK_LOST"
        );
      }

      if (!canReadForms) continue;

      if (!page.encryptedAccessToken) {
        summary.pagesFailed += 1;
        const msg = `Page "${page.name}" (${page.externalAccountId}) has no Page Access Token.`;
        warnings.push(msg);
        await appendMetaSyncLog(jobId, "warn", msg, { pageId: page.externalAccountId });
        continue;
      }

      let pageToken: string;
      try {
        pageToken = decryptSecret(page.encryptedAccessToken);
      } catch {
        summary.pagesFailed += 1;
        const msg = `Failed to decrypt Page Access Token for "${page.name}".`;
        warnings.push(msg);
        await appendMetaSyncLog(jobId, "warn", msg, { pageId: page.externalAccountId });
        continue;
      }

      try {
        const formRes = await fetchMetaGraphPaginated(
          {
            graphApiVersion,
            path: `/${page.externalAccountId}/leadgen_forms`,
            accessToken: pageToken,
            appSecret: config.META_APP_SECRET,
            params: { fields: META_LEAD_FORM_FIELDS },
            operation: "lead_forms_sync",
            limit: META_SYNC_PAGE_LIMIT,
            maxPages: META_SYNC_MAX_PAGES,
          },
          metaGraphLeadFormSchema
        );

        const upsertRes = await upsertLeadFormsForPage(page.id, formRes.items, {
          completeSync: !formRes.truncated,
        });

        for (const [extId, intId] of upsertRes.externalToInternalId.entries()) {
          externalFormIdToInternalId.set(extId, intId);
        }

        summary.pagesProcessed += 1;
        summary.leadFormsUpserted += upsertRes.upsertedCount;
        summary.archivedEntities += upsertRes.archivedCount;

        if (formRes.truncated) {
          const msg = `Lead forms pagination truncated for Page "${page.name}"; skipped soft-archival for safety.`;
          warnings.push(msg);
          await appendMetaSyncLog(jobId, "warn", msg, { pageId: page.externalAccountId });
        }
      } catch (err) {
        if (
          err instanceof AppError &&
          (err.errorCode === "META_TOKEN_EXPIRED" || err.errorCode === "META_PERMISSION_REVOKED")
        ) {
          throw err;
        }
        summary.pagesFailed += 1;
        const msg = `Failed to sync Lead Forms for Page "${page.name}": ${err instanceof Error ? err.message : "Unknown error"}`;
        warnings.push(msg);
        await appendMetaSyncLog(jobId, "warn", msg, { pageId: page.externalAccountId });
      }
    }

    const canReadAds = grantedScopes.has("ads_read");
    if (targets.adAccounts.length > 0 && !canReadAds) {
      const msg = "Skipped Ad Account sync: connection is missing ads_read scope.";
      warnings.push(msg);
      await appendMetaSyncLog(jobId, "warn", msg);
    }

    for (const adAccount of targets.adAccounts) {
      const stillOwns = await renewMetaSyncJobLease(
        jobId,
        lockOwnerId,
        META_SYNC_LEASE_TTL_MS
      );
      if (!stillOwns) {
        throw new AppError(
          "Sync job lock was lost due to lease expiration.",
          409,
          "META_SYNC_LOCK_LOST"
        );
      }

      if (!canReadAds) continue;

      const actPath = normalizeAdAccountPathId(adAccount.externalAccountId);

      let campaigns: MetaGraphCampaign[] = [];
      let campaignsComplete = false;
      let adSets: MetaGraphAdSet[] = [];
      let adSetsComplete = false;
      let ads: MetaGraphAd[] = [];
      let adsComplete = false;
      let accountHadError = false;

      try {
        const campRes = await fetchMetaGraphPaginated(
          {
            graphApiVersion,
            path: `/${actPath}/campaigns`,
            accessToken: userAccessToken,
            appSecret: config.META_APP_SECRET,
            params: { fields: META_CAMPAIGN_FIELDS },
            operation: "campaigns_sync",
            limit: META_SYNC_PAGE_LIMIT,
            maxPages: META_SYNC_MAX_PAGES,
          },
          metaGraphCampaignSchema
        );
        campaigns = campRes.items;
        campaignsComplete = !campRes.truncated;
        if (campRes.truncated) {
          const msg = `Campaigns pagination truncated for Ad Account "${adAccount.name}"; archival skipped.`;
          warnings.push(msg);
          await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
        }
      } catch (err) {
        if (
          err instanceof AppError &&
          (err.errorCode === "META_TOKEN_EXPIRED" || err.errorCode === "META_PERMISSION_REVOKED")
        ) {
          throw err;
        }
        accountHadError = true;
        const msg = `Failed to fetch campaigns for Ad Account "${adAccount.name}": ${err instanceof Error ? err.message : "Unknown error"}`;
        warnings.push(msg);
        await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
      }

      if (!accountHadError) {
        try {
          const adSetRes = await fetchMetaGraphPaginated(
            {
              graphApiVersion,
              path: `/${actPath}/adsets`,
              accessToken: userAccessToken,
              appSecret: config.META_APP_SECRET,
              params: { fields: META_ADSET_FIELDS },
              operation: "adsets_sync",
              limit: META_SYNC_PAGE_LIMIT,
              maxPages: META_SYNC_MAX_PAGES,
            },
            metaGraphAdSetSchema
          );
          adSets = adSetRes.items;
          adSetsComplete = !adSetRes.truncated;
          if (adSetRes.truncated) {
            const msg = `Ad Sets pagination truncated for Ad Account "${adAccount.name}"; archival skipped.`;
            warnings.push(msg);
            await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
          }
        } catch (err) {
          if (
            err instanceof AppError &&
            (err.errorCode === "META_TOKEN_EXPIRED" || err.errorCode === "META_PERMISSION_REVOKED")
          ) {
            throw err;
          }
          accountHadError = true;
          const msg = `Failed to fetch ad sets for Ad Account "${adAccount.name}": ${err instanceof Error ? err.message : "Unknown error"}`;
          warnings.push(msg);
          await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
        }
      }

      if (!accountHadError) {
        try {
          const adRes = await fetchMetaGraphPaginated(
            {
              graphApiVersion,
              path: `/${actPath}/ads`,
              accessToken: userAccessToken,
              appSecret: config.META_APP_SECRET,
              params: { fields: META_AD_FIELDS },
              operation: "ads_sync",
              limit: META_SYNC_PAGE_LIMIT,
              maxPages: META_SYNC_MAX_PAGES,
            },
            metaGraphAdSchema
          );
          ads = adRes.items;
          adsComplete = !adRes.truncated;
          if (adRes.truncated) {
            const msg = `Ads pagination truncated for Ad Account "${adAccount.name}"; archival skipped.`;
            warnings.push(msg);
            await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
          }
        } catch (err) {
          if (
            err instanceof AppError &&
            (err.errorCode === "META_TOKEN_EXPIRED" || err.errorCode === "META_PERMISSION_REVOKED")
          ) {
            throw err;
          }
          accountHadError = true;
          const msg = `Failed to fetch ads for Ad Account "${adAccount.name}": ${err instanceof Error ? err.message : "Unknown error"}`;
          warnings.push(msg);
          await appendMetaSyncLog(jobId, "warn", msg, { adAccountId: adAccount.externalAccountId });
        }
      }

      const upsertRes = await upsertAdAccountHierarchy(adAccount.id, {
        campaigns,
        adSets,
        ads,
        externalFormIdToInternalId,
        completeFlags: {
          campaignsComplete,
          adSetsComplete,
          adsComplete,
        },
      });

      summary.campaignsUpserted += upsertRes.campaignsUpserted;
      summary.adSetsUpserted += upsertRes.adSetsUpserted;
      summary.adsUpserted += upsertRes.adsUpserted;
      summary.archivedEntities +=
        upsertRes.archivedCampaigns + upsertRes.archivedAdSets + upsertRes.archivedAds;

      if (accountHadError) {
        summary.adAccountsFailed += 1;
      } else {
        summary.adAccountsProcessed += 1;
      }
    }

    const totalTargets = targets.pages.length + targets.adAccounts.length;
    const totalFailures = summary.pagesFailed + summary.adAccountsFailed;
    const allFailed = totalTargets > 0 && totalFailures === totalTargets;
    const partialFailure = warnings.length > 0;

    if (allFailed) {
      await appendMetaSyncLog(jobId, "error", "All Meta sync targets failed.", { summary });
      await finalizeMetaSyncJob({
        jobId,
        lockOwnerId,
        status: "failed",
        errorMessage: warnings[0] ?? "Meta metadata synchronization failed.",
        metadata: { connectionId: connection.id, partialFailure: true, summary, warnings },
      });
      throw new AppError(
        warnings[0] ?? "Meta metadata synchronization failed for all connected assets.",
        502,
        "META_SYNC_FAILED"
      );
    }

    await appendMetaSyncLog(jobId, "info", "Completed Meta metadata synchronization.", {
      summary,
      partialFailure,
    });

    await finalizeMetaSyncJob({
      jobId,
      lockOwnerId,
      status: "completed",
      metadata: {
        connectionId: connection.id,
        partialFailure,
        recoveredStaleLock,
        summary,
        warnings,
      },
    });

    await backfillMissingIncomingLeadLinks(connection.id).catch((err) => {
      logger.warn({ err, connectionId: connection.id }, "Post-sync incoming lead link backfill failed");
    });

    await recordAuditLog({
      userId,
      action: "advertising:meta_metadata_synced",
      entityType: "ad_platform_connections",
      entityId: connection.id,
      newData: {
        jobId,
        partialFailure,
        ...summary,
      },
    });

    return {
      jobId,
      status: "completed",
      partialFailure,
      recoveredStaleLock,
      summary,
      warnings,
    };
  } catch (error) {
    if (error instanceof AppError && error.errorCode === "META_TOKEN_EXPIRED") {
      await markMetaConnectionStatus({
        connectionId: connection.id,
        ownershipScope: scope,
        status: "expired",
        errorMessage: "Meta access token expired or was revoked during metadata sync.",
      });
    } else if (error instanceof AppError && error.errorCode === "META_PERMISSION_REVOKED") {
      await markMetaConnectionHealthById({
        connectionId: connection.id,
        status: "error",
        errorMessage: error.message,
        metadataPatch: {
          errorCode: "META_PERMISSION_REVOKED",
          requiresReauthorization: true,
          lastAuthFailureAt: Date.now(),
        },
      });
    }

    if (!(error instanceof AppError && error.errorCode === "META_SYNC_FAILED")) {
      const msg = error instanceof Error ? error.message : "Unknown metadata sync error";
      await appendMetaSyncLog(jobId, "error", msg).catch(() => {});
      await finalizeMetaSyncJob({
        jobId,
        lockOwnerId,
        status: "failed",
        errorMessage: msg,
        metadata: { connectionId: connection.id, summary, warnings },
      }).catch(() => {});
    }

    logger.error(
      {
        event: "META_METADATA_SYNC_FAILED",
        connectionId: connection.id,
        jobId,
        error: error instanceof Error ? error.message : "UnknownError",
      },
      "Meta metadata synchronization failed"
    );

    throw error;
  }
}

export async function getMetaSyncStatus(
  ownershipScope: MetaOwnershipScope
): Promise<MetaSyncStatusDto> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findMetaConnection(scope);
  const latest = await findLatestMetaSyncJob();

  let parsedMetadata: Record<string, unknown> | null = null;
  if (latest?.metadata) {
    try {
      parsedMetadata = JSON.parse(latest.metadata) as Record<string, unknown>;
    } catch {}
  }

  return {
    connectionStatus: connection?.status ?? "missing",
    latestJob: latest
      ? {
          id: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          metadata: parsedMetadata,
          startedAt: latest.startedAt,
          completedAt: latest.completedAt,
          logs: latest.logs.map((l) => ({
            id: l.id,
            level: l.level,
            message: l.message,
            createdAt: l.createdAt,
          })),
        }
      : null,
  };
}

export async function getMetaAdvertisingHierarchy(
  ownershipScope: MetaOwnershipScope
): Promise<MetaAdvertisingHierarchyDto> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findMetaConnection(scope);
  if (!connection) {
    return { businesses: [], adAccounts: [], pages: [] };
  }
  return await findMetaAdvertisingHierarchy(connection.id);
}
