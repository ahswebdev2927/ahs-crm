import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  GOOGLE_ADS_REQUIRED_SCOPE,
  GOOGLE_SYNC_LEASE_TTL_MS,
} from "../constants/google.constants";
import {
  fetchGoogleAdGroups,
  fetchGoogleAds,
  fetchGoogleCampaignLeadFormLinks,
  fetchGoogleCampaigns,
  fetchGoogleCustomerLeadFormLinks,
  fetchGoogleLeadFormAssets,
  GoogleAdsApiError,
} from "../providers/google/google-ads.client";
import { formatGoogleCustomerId } from "../schemas/google-discovery.schema";
import {
  googleConnectionMetadataSchema,
  googleOwnershipScopeSchema,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";
import {
  findGoogleConnection,
  updateGoogleConnectionMetadataPatch,
} from "../repositories/google-connection.repository";
import {
  acquireGoogleSyncJobLock,
  appendGoogleSyncLog,
  archiveDisconnectedGoogleAssetsMetadata,
  finalizeGoogleSyncJob,
  findConnectedGoogleSyncTargets,
  findGoogleAdvertisingHierarchy,
  findLatestGoogleSyncJob,
  renewGoogleSyncJobLease,
  updateGoogleSyncAccountAccessibility,
  upsertGoogleAccountHierarchy,
  type ConnectedGoogleSyncTarget,
  type GoogleAdvertisingHierarchyDto,
} from "../repositories/google-sync.repository";
import {
  getGoogleOAuthConfig,
  runWithGoogleAuthRetry,
  type GoogleOAuthDeps,
} from "./google-oauth.service";

export interface GoogleSyncResult {
  jobId: string;
  status: "completed" | "failed";
  partialFailure: boolean;
  recoveredStaleLock: boolean;
  summary: {
    accountsProcessed: number;
    accountsFailed: number;
    leadFormsUpserted: number;
    campaignsUpserted: number;
    adGroupsUpserted: number;
    adsUpserted: number;
    archivedEntities: number;
  };
  warnings: string[];
}

export interface GoogleSyncStatusDto {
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

function isConnectionLevelAuthError(error: unknown): boolean {
  return (
    error instanceof AppError &&
    (error.errorCode === "GOOGLE_CONSENT_REVOKED" ||
      error.errorCode === "GOOGLE_TOKEN_DECRYPT_FAILED" ||
      error.errorCode === "GOOGLE_NOT_CONNECTED" ||
      error.errorCode === "GOOGLE_REFRESH_TOKEN_MISSING")
  );
}

async function fetchChildAccountResources(
  scope: GoogleOwnershipScope,
  connectionId: string,
  mccCustomerId: string,
  target: ConnectedGoogleSyncTarget,
  deps?: GoogleOAuthDeps
) {
  const { result } = await runWithGoogleAuthRetry(
    scope,
    connectionId,
    async (auth) => {
      const baseInput = {
        ...auth,
        mccCustomerId,
        childCustomerId: target.externalAccountId,
      };
      const [
        leadFormAssets,
        campaignLinks,
        customerLinks,
        campaigns,
        adGroups,
        ads,
      ] = await Promise.all([
        fetchGoogleLeadFormAssets(baseInput, deps?.fetchFn),
        fetchGoogleCampaignLeadFormLinks(baseInput, deps?.fetchFn),
        fetchGoogleCustomerLeadFormLinks(baseInput, deps?.fetchFn),
        fetchGoogleCampaigns(baseInput, deps?.fetchFn),
        fetchGoogleAdGroups(baseInput, deps?.fetchFn),
        fetchGoogleAds(baseInput, deps?.fetchFn),
      ]);
      return {
        leadFormAssets,
        campaignLinks,
        customerLinks,
        campaigns,
        adGroups,
        ads,
      };
    },
    deps
  );

  return result;
}

/**
 * Synchronizes Campaigns, Ad Groups, Ads, Lead Form Assets, and Asset Links
 * across all connected Google Ads child accounts under the verified MCC.
 */
export async function syncGoogleMetadata(
  userId: string,
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<GoogleSyncResult> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);

  if (!connection || connection.status !== "connected" || !connection.accessToken) {
    throw new AppError(
      "Google Ads is not connected. Connect Google Ads first before syncing metadata.",
      400,
      "GOOGLE_NOT_CONNECTED"
    );
  }

  const config = getGoogleOAuthConfig();
  const mccCustomerId = config.GOOGLE_ADS_MCC_CUSTOMER_ID;

  let storedMccId: string | null = null;
  let grantedScopes = new Set<string>();
  if (connection.metadata) {
    try {
      const parsed = googleConnectionMetadataSchema.safeParse(
        JSON.parse(connection.metadata)
      );
      if (parsed.success) {
        storedMccId = parsed.data.mccCustomerId;
        grantedScopes = new Set(parsed.data.grantedScopes);
      }
    } catch {
      storedMccId = null;
    }
  }

  if (storedMccId && storedMccId !== mccCustomerId) {
    const mismatchMsg = `Configured GOOGLE_ADS_MCC_CUSTOMER_ID (${formatGoogleCustomerId(mccCustomerId)}) differs from connected MCC (${formatGoogleCustomerId(storedMccId)}). Please reconnect Google Ads.`;
    await updateGoogleConnectionMetadataPatch({
      connectionId: connection.id,
      ownershipScope: scope,
      metadataPatch: { mccVerificationError: mismatchMsg },
    });
    throw new AppError(mismatchMsg, 409, "GOOGLE_MCC_MISMATCH");
  }

  if (grantedScopes.size > 0 && !grantedScopes.has(GOOGLE_ADS_REQUIRED_SCOPE)) {
    throw new AppError(
      "Google Ads API scope (adwords) is missing on the current connection. Please reconnect Google Ads.",
      403,
      "GOOGLE_PERMISSIONS_MISSING"
    );
  }

  const lockOwnerId = crypto.randomUUID();
  const { jobId, recoveredStaleLock } = await acquireGoogleSyncJobLock({
    connectionId: connection.id,
    triggeredByUserId: userId,
    lockOwnerId,
    leaseTtlMs: GOOGLE_SYNC_LEASE_TTL_MS,
  });

  const warnings: string[] = [];
  const summary = {
    accountsProcessed: 0,
    accountsFailed: 0,
    leadFormsUpserted: 0,
    campaignsUpserted: 0,
    adGroupsUpserted: 0,
    adsUpserted: 0,
    archivedEntities: 0,
  };

  try {
    const targets = await findConnectedGoogleSyncTargets(connection.id);
    await appendGoogleSyncLog(jobId, "info", "Started Google Ads metadata synchronization.", {
      accountsCount: targets.length,
      mccCustomerId,
      recoveredStaleLock,
    });

    await archiveDisconnectedGoogleAssetsMetadata(connection.id);

    for (const target of targets) {
      const stillOwns = await renewGoogleSyncJobLease(
        jobId,
        lockOwnerId,
        GOOGLE_SYNC_LEASE_TTL_MS
      );
      if (!stillOwns) {
        throw new AppError(
          "Google sync job lock was lost due to lease expiration.",
          409,
          "GOOGLE_SYNC_LOCK_LOST"
        );
      }

      const formattedId = formatGoogleCustomerId(target.externalAccountId);

      let fetched: Awaited<ReturnType<typeof fetchChildAccountResources>>;
      try {
        fetched = await fetchChildAccountResources(
          scope,
          connection.id,
          mccCustomerId,
          target,
          deps
        );
      } catch (err) {
        if (isConnectionLevelAuthError(err)) {
          throw err;
        }

        const errMsg =
          err instanceof GoogleAdsApiError || err instanceof AppError
            ? err.message
            : "Failed to query Google Ads metadata for this child account.";
        summary.accountsFailed += 1;
        const warningMsg = `Child account "${target.name}" (${formattedId}): ${errMsg}`;
        warnings.push(warningMsg);

        await updateGoogleSyncAccountAccessibility({
          accountId: target.id,
          connectionId: connection.id,
          accessibilityError: errMsg,
        }).catch(() => {});

        await appendGoogleSyncLog(jobId, "warn", warningMsg, {
          accountId: target.externalAccountId,
        });
        continue;
      }

      const truncatedSections: string[] = [];
      if (fetched.leadFormAssets.truncated) truncatedSections.push("lead forms");
      if (fetched.campaigns.truncated) truncatedSections.push("campaigns");
      if (fetched.adGroups.truncated) truncatedSections.push("ad groups");
      if (fetched.ads.truncated) truncatedSections.push("ads");
      if (fetched.campaignLinks.truncated || fetched.customerLinks.truncated) {
        truncatedSections.push("lead form links");
      }

      if (truncatedSections.length > 0) {
        const truncMsg = `Child account "${target.name}" (${formattedId}) pagination truncated for ${truncatedSections.join(", ")}; soft-archival skipped for truncated sections.`;
        warnings.push(truncMsg);
        await appendGoogleSyncLog(jobId, "warn", truncMsg, {
          accountId: target.externalAccountId,
        });
      }

      const upsertRes = await upsertGoogleAccountHierarchy({
        accountId: target.id,
        accountCurrency: target.currency,
        campaigns: fetched.campaigns.items,
        adGroups: fetched.adGroups.items,
        ads: fetched.ads.items,
        leadFormAssets: fetched.leadFormAssets.items,
        campaignLeadFormLinks: fetched.campaignLinks.items,
        customerLeadFormLinks: fetched.customerLinks.items,
        completeFlags: {
          leadFormsComplete: !fetched.leadFormAssets.truncated,
          campaignsComplete: !fetched.campaigns.truncated,
          adGroupsComplete: !fetched.adGroups.truncated,
          adsComplete: !fetched.ads.truncated,
        },
      });

      const syncedAt = deps?.nowFn ? deps.nowFn() : Date.now();
      await updateGoogleSyncAccountAccessibility({
        accountId: target.id,
        connectionId: connection.id,
        accessibilityError: null,
        syncedAt,
      }).catch(() => {});

      summary.accountsProcessed += 1;
      summary.leadFormsUpserted += upsertRes.leadFormsUpserted;
      summary.campaignsUpserted += upsertRes.campaignsUpserted;
      summary.adGroupsUpserted += upsertRes.adGroupsUpserted;
      summary.adsUpserted += upsertRes.adsUpserted;
      summary.archivedEntities +=
        upsertRes.archivedLeadForms +
        upsertRes.archivedCampaigns +
        upsertRes.archivedAdGroups +
        upsertRes.archivedAds;
    }

    const allFailed = targets.length > 0 && summary.accountsFailed === targets.length;
    const partialFailure = warnings.length > 0;

    if (allFailed) {
      await appendGoogleSyncLog(jobId, "error", "All Google Ads sync targets failed.", {
        summary,
      });
      await finalizeGoogleSyncJob({
        jobId,
        lockOwnerId,
        status: "failed",
        errorMessage: warnings[0] ?? "Google Ads metadata synchronization failed.",
        metadata: { connectionId: connection.id, partialFailure: true, summary, warnings },
      });
      throw new AppError(
        warnings[0] ?? "Google Ads metadata synchronization failed for all connected child accounts.",
        502,
        "GOOGLE_SYNC_FAILED"
      );
    }

    await appendGoogleSyncLog(jobId, "info", "Completed Google Ads metadata synchronization.", {
      summary,
      partialFailure,
    });

    await finalizeGoogleSyncJob({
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

    await recordAuditLog({
      userId,
      action: "advertising:google_metadata_synced",
      entityType: "ad_platform_connections",
      entityId: connection.id,
      newData: {
        ownershipType: scope.ownershipType,
        customerId: scope.customerId,
        mccCustomerId,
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
    if (!(error instanceof AppError && error.errorCode === "GOOGLE_SYNC_FAILED")) {
      const msg = error instanceof Error ? error.message : "Unknown Google metadata sync error";
      await appendGoogleSyncLog(jobId, "error", msg).catch(() => {});
      await finalizeGoogleSyncJob({
        jobId,
        lockOwnerId,
        status: "failed",
        errorMessage: msg,
        metadata: { connectionId: connection.id, summary, warnings },
      }).catch(() => {});
    }

    logger.error(
      {
        event: "GOOGLE_METADATA_SYNC_FAILED",
        connectionId: connection.id,
        jobId,
        error: error instanceof Error ? error.message : "UnknownError",
      },
      "Google Ads metadata synchronization failed"
    );

    throw error;
  }
}

export async function getGoogleSyncStatus(
  ownershipScope: GoogleOwnershipScope
): Promise<GoogleSyncStatusDto> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);
  const latest = await findLatestGoogleSyncJob();

  let parsedMetadata: Record<string, unknown> | null = null;
  if (latest?.metadata) {
    try {
      parsedMetadata = JSON.parse(latest.metadata) as Record<string, unknown>;
    } catch {
      parsedMetadata = null;
    }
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

export async function getGoogleAdvertisingHierarchy(
  ownershipScope: GoogleOwnershipScope
): Promise<GoogleAdvertisingHierarchyDto> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);
  if (!connection) {
    return { mccCustomerId: null, mccDescriptiveName: null, accounts: [] };
  }
  return await findGoogleAdvertisingHierarchy(connection.id);
}
