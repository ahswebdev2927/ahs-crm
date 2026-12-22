import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecret, encryptSecret } from "../utils/encryption";
import {
  META_ACTIVE_AD_ACCOUNT_STATUS,
  META_AD_ACCOUNT_STATUS_LABELS,
  META_PAGE_GENERAL_TASKS,
  META_PAGE_LEAD_ADS_REQUIRED_SCOPES,
  META_PAGE_LEAD_ADS_REQUIRED_TASKS,
} from "../constants/meta.constants";
import { fetchMetaGraphPaginated } from "../providers/meta/meta-graph.client";
import {
  metaAssetMetadataSchema,
  metaGraphAdAccountSchema,
  metaGraphBusinessSchema,
  metaGraphPageSchema,
  saveMetaAssetsSelectionSchema,
  type MetaGraphAdAccount,
  type MetaGraphBusiness,
  type MetaGraphPage,
  type MetaPageWebhookSubscription,
  type SaveMetaAssetsSelectionInput,
} from "../schemas/meta-discovery.schema";
import { parseMetaAssetMetadataSafe } from "../repositories/meta-webhook.repository";
import {
  metaConnectionMetadataSchema,
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import {
  findMetaConnection,
  markMetaConnectionStatus,
} from "../repositories/meta-connection.repository";
import {
  findMetaAssetsByConnection,
  syncSelectedMetaAssetsTransaction,
  type PersistableMetaAssetInput,
} from "../repositories/meta-asset.repository";
import { getMetaOAuthConfig } from "./meta-oauth.service";

export interface MetaSourceStatus {
  ok: boolean;
  truncated: boolean;
  error: string | null;
}

export interface DiscoveredMetaPageDto {
  externalId: string;
  name: string;
  category: string | null;
  businessId: string | null;
  businessName: string | null;
  tasks: string[];
  hasPageToken: boolean;
  generalReady: boolean;
  generalReadinessReason: string | null;
  leadAdsEligible: boolean;
  leadAdsEligibilityReason: string | null;
  isSelected: boolean;
  persistedStatus: string | null;
  webhookSubscription: MetaPageWebhookSubscription | null;
}

export interface DiscoveredMetaAdAccountDto {
  externalId: string;
  accountId: string | null;
  name: string;
  currency: string;
  timezone: string;
  accountStatus: number;
  accountStatusLabel: string;
  disableReason: number | null;
  businessId: string | null;
  businessName: string | null;
  userTasks: string[];
  generalReady: boolean;
  generalReadinessReason: string | null;
  isSelected: boolean;
  persistedStatus: string | null;
}

export interface MetaDiscoveryResult {
  connectionId: string;
  revision: number;
  businessDiscoveryMode: "full" | "derived";
  discoveryComplete: boolean;
  canSaveSelection: boolean;
  sources: {
    businesses: MetaSourceStatus;
    pages: MetaSourceStatus;
    adAccounts: MetaSourceStatus;
  };
  businesses: MetaGraphBusiness[];
  pages: DiscoveredMetaPageDto[];
  adAccounts: DiscoveredMetaAdAccountDto[];
}

interface InternalDiscoveredPage extends DiscoveredMetaPageDto {
  rawPageAccessToken: string | null;
}

interface InternalDiscoveryResult extends MetaDiscoveryResult {
  pages: InternalDiscoveredPage[];
}

function evaluatePageReadiness(
  page: MetaGraphPage,
  grantedScopes: Set<string>
): {
  generalReady: boolean;
  generalReadinessReason: string | null;
  leadAdsEligible: boolean;
  leadAdsEligibilityReason: string | null;
} {
  const hasPageToken = Boolean(page.access_token);
  const taskSet = new Set(page.tasks);

  const hasGeneralTask = META_PAGE_GENERAL_TASKS.some((task) => taskSet.has(task));
  let generalReady = true;
  let generalReadinessReason: string | null = null;

  if (!hasPageToken) {
    generalReady = false;
    generalReadinessReason = "Meta did not return a Page Access Token for this Page.";
  } else if (!hasGeneralTask) {
    generalReady = false;
    generalReadinessReason = "Missing MANAGE or ADVERTISE task on this Page.";
  }

  const missingLeadTasks = META_PAGE_LEAD_ADS_REQUIRED_TASKS.filter((task) => !taskSet.has(task));
  const missingScopes = META_PAGE_LEAD_ADS_REQUIRED_SCOPES.filter(
    (scope) => !grantedScopes.has(scope)
  );

  let leadAdsEligible = true;
  let leadAdsEligibilityReason: string | null = null;

  if (!hasPageToken) {
    leadAdsEligible = false;
    leadAdsEligibilityReason = "Page Access Token is required for webhook and lead retrieval.";
  } else if (missingLeadTasks.length > 0) {
    leadAdsEligible = false;
    leadAdsEligibilityReason = `Requires Page tasks: ${missingLeadTasks.join(", ")}.`;
  } else if (missingScopes.length > 0) {
    leadAdsEligible = false;
    leadAdsEligibilityReason = `Connection missing required scopes: ${missingScopes.join(", ")}.`;
  }

  return {
    generalReady,
    generalReadinessReason,
    leadAdsEligible,
    leadAdsEligibilityReason,
  };
}

function evaluateAdAccountReadiness(account: MetaGraphAdAccount): {
  generalReady: boolean;
  generalReadinessReason: string | null;
  accountStatusLabel: string;
} {
  const statusLabel =
    META_AD_ACCOUNT_STATUS_LABELS[account.account_status] ?? `Status ${account.account_status}`;

  if (account.account_status !== META_ACTIVE_AD_ACCOUNT_STATUS) {
    return {
      generalReady: false,
      generalReadinessReason: `Ad account is ${statusLabel} (status ${account.account_status}). Only Active accounts can be connected.`,
      accountStatusLabel: statusLabel,
    };
  }

  return {
    generalReady: true,
    generalReadinessReason: null,
    accountStatusLabel: statusLabel,
  };
}

function isTokenExpiredError(reason: unknown): reason is AppError {
  return reason instanceof AppError && reason.errorCode === "META_TOKEN_EXPIRED";
}

function extractSafeErrorMessage(reason: unknown, fallback: string): string {
  if (reason instanceof AppError) {
    return reason.message;
  }
  return fallback;
}

async function discoverMetaAssetsInternal(
  ownershipScope: MetaOwnershipScope
): Promise<InternalDiscoveryResult> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findMetaConnection(scope);

  if (!connection || connection.status === "disconnected" || !connection.accessToken) {
    throw new AppError(
      "Meta is not connected. Connect Meta via OAuth before discovering assets.",
      400,
      "META_NOT_CONNECTED"
    );
  }

  const now = Date.now();
  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= now) {
    await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Meta access token has expired. Please reconnect.",
    });
    throw new AppError(
      "Meta access token has expired. Please reconnect.",
      401,
      "META_TOKEN_EXPIRED"
    );
  }

  let userAccessToken: string;
  try {
    userAccessToken = decryptSecret(connection.accessToken);
  } catch {
    await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "error",
      errorMessage: "Stored Meta credentials could not be decrypted. Please reconnect.",
    });
    throw new AppError(
      "Stored Meta credentials could not be decrypted. Please reconnect.",
      500,
      "META_DECRYPTION_FAILED"
    );
  }

  let grantedScopes = new Set<string>();
  if (connection.metadata) {
    try {
      const parsedMeta = metaConnectionMetadataSchema.safeParse(JSON.parse(connection.metadata));
      if (parsedMeta.success) {
        grantedScopes = new Set(parsedMeta.data.grantedScopes);
      }
    } catch {
      grantedScopes = new Set<string>();
    }
  }

  const config = getMetaOAuthConfig();
  const hasBusinessScope = grantedScopes.has("business_management");
  const pageFields = hasBusinessScope
    ? "id,name,category,access_token,tasks,business{id,name}"
    : "id,name,category,access_token,tasks";
  const adAccountFields = hasBusinessScope
    ? "id,account_id,name,currency,timezone_name,account_status,disable_reason,user_tasks,business{id,name}"
    : "id,account_id,name,currency,timezone_name,account_status,disable_reason,user_tasks";

  // Execute Graph API discovery calls sequentially to avoid bursting Meta rate limits,
  // while preserving independent partial-failure handling and token-expiry detection.
  const persistedRows = await findMetaAssetsByConnection(connection.id);

  const bizResult = hasBusinessScope
    ? await fetchMetaGraphPaginated(
        {
          graphApiVersion: config.META_GRAPH_API_VERSION,
          path: "/me/businesses",
          accessToken: userAccessToken,
          appSecret: config.META_APP_SECRET,
          params: { fields: "id,name" },
          operation: "discover_businesses",
        },
        metaGraphBusinessSchema
      ).then(
        (res) => ({ status: "fulfilled" as const, value: res }),
        (reason) => ({ status: "rejected" as const, reason })
      )
    : null;

  if (bizResult?.status === "rejected" && isTokenExpiredError(bizResult.reason)) {
    await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Meta access token has expired or been revoked. Please reconnect.",
    });
    throw new AppError(
      "Meta access token has expired or been revoked. Please reconnect.",
      401,
      "META_TOKEN_EXPIRED"
    );
  }

  const pagesResult = await fetchMetaGraphPaginated(
    {
      graphApiVersion: config.META_GRAPH_API_VERSION,
      path: "/me/accounts",
      accessToken: userAccessToken,
      appSecret: config.META_APP_SECRET,
      params: { fields: pageFields },
      operation: "discover_pages",
    },
    metaGraphPageSchema
  ).then(
    (res) => ({ status: "fulfilled" as const, value: res }),
    (reason) => ({ status: "rejected" as const, reason })
  );

  if (pagesResult.status === "rejected" && isTokenExpiredError(pagesResult.reason)) {
    await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Meta access token has expired or been revoked. Please reconnect.",
    });
    throw new AppError(
      "Meta access token has expired or been revoked. Please reconnect.",
      401,
      "META_TOKEN_EXPIRED"
    );
  }

  const adAccountsResult = await fetchMetaGraphPaginated(
    {
      graphApiVersion: config.META_GRAPH_API_VERSION,
      path: "/me/adaccounts",
      accessToken: userAccessToken,
      appSecret: config.META_APP_SECRET,
      params: {
        fields: adAccountFields,
      },
      operation: "discover_ad_accounts",
    },
    metaGraphAdAccountSchema
  ).then(
    (res) => ({ status: "fulfilled" as const, value: res }),
    (reason) => ({ status: "rejected" as const, reason })
  );

  if (adAccountsResult.status === "rejected" && isTokenExpiredError(adAccountsResult.reason)) {
    await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Meta access token has expired or been revoked. Please reconnect.",
    });
    throw new AppError(
      "Meta access token has expired or been revoked. Please reconnect.",
      401,
      "META_TOKEN_EXPIRED"
    );
  }

  const persistedPageMap = new Map(
    persistedRows
      .filter((r) => r.assetType === "page")
      .map((r) => [r.externalAccountId, r])
  );
  const persistedAdAccountMap = new Map(
    persistedRows
      .filter((r) => r.assetType === "ad_account")
      .map((r) => [r.externalAccountId, r])
  );

  const businessMap = new Map<string, MetaGraphBusiness>();
  let businessesStatus: MetaSourceStatus = {
    ok: true,
    truncated: false,
    error: null,
  };

  if (bizResult) {
    if (bizResult.status === "fulfilled") {
      for (const b of bizResult.value.items) {
        businessMap.set(b.id, b);
      }
      businessesStatus = {
        ok: true,
        truncated: bizResult.value.truncated,
        error: null,
      };
    } else {
      businessesStatus = {
        ok: false,
        truncated: false,
        error: extractSafeErrorMessage(
          bizResult.reason,
          "Unable to load Business Portfolios from Meta."
        ),
      };
    }
  }

  let pagesStatus: MetaSourceStatus;
  const pages: InternalDiscoveredPage[] = [];
  if (pagesResult.status === "fulfilled") {
    pagesStatus = {
      ok: true,
      truncated: pagesResult.value.truncated,
      error: null,
    };
    for (const page of pagesResult.value.items) {
      if (page.business) {
        businessMap.set(page.business.id, page.business);
      }
      const normalizedPage: MetaGraphPage = {
        ...page,
        tasks: page.tasks ?? [],
      };
      const readiness = evaluatePageReadiness(normalizedPage, grantedScopes);
      const persisted = persistedPageMap.get(page.id);
      const persistedMeta = parseMetaAssetMetadataSafe(persisted?.metadata ?? null);
      pages.push({
        externalId: page.id,
        name: page.name,
        category: page.category ?? null,
        businessId: page.business?.id ?? null,
        businessName: page.business?.name ?? null,
        tasks: normalizedPage.tasks,
        hasPageToken: Boolean(page.access_token),
        generalReady: readiness.generalReady,
        generalReadinessReason: readiness.generalReadinessReason,
        leadAdsEligible: readiness.leadAdsEligible,
        leadAdsEligibilityReason: readiness.leadAdsEligibilityReason,
        isSelected: persisted?.status === "connected",
        persistedStatus: persisted?.status ?? null,
        webhookSubscription:
          persisted?.status === "connected"
            ? persistedMeta?.webhookSubscription ?? null
            : null,
        rawPageAccessToken: page.access_token ?? null,
      });
    }
  } else {
    pagesStatus = {
      ok: false,
      truncated: false,
      error: extractSafeErrorMessage(pagesResult.reason, "Failed to retrieve Facebook Pages."),
    };
  }

  let adAccountsStatus: MetaSourceStatus;
  const adAccounts: DiscoveredMetaAdAccountDto[] = [];
  if (adAccountsResult.status === "fulfilled") {
    adAccountsStatus = {
      ok: true,
      truncated: adAccountsResult.value.truncated,
      error: null,
    };
    for (const account of adAccountsResult.value.items) {
      if (account.business) {
        businessMap.set(account.business.id, account.business);
      }
      const normalizedAccount: MetaGraphAdAccount = {
        ...account,
        user_tasks: account.user_tasks ?? [],
      };
      const readiness = evaluateAdAccountReadiness(normalizedAccount);
      const persisted = persistedAdAccountMap.get(account.id);
      adAccounts.push({
        externalId: account.id,
        accountId: account.account_id ?? null,
        name: account.name?.trim() || account.id,
        currency: account.currency?.trim() || "INR",
        timezone: account.timezone_name?.trim() || "Asia/Kolkata",
        accountStatus: account.account_status,
        accountStatusLabel: readiness.accountStatusLabel,
        disableReason: account.disable_reason ?? null,
        businessId: account.business?.id ?? null,
        businessName: account.business?.name ?? null,
        userTasks: normalizedAccount.user_tasks,
        generalReady: readiness.generalReady,
        generalReadinessReason: readiness.generalReadinessReason,
        isSelected: persisted?.status === "connected" || persisted?.status === "active",
        persistedStatus: persisted?.status ?? null,
      });
    }
  } else {
    adAccountsStatus = {
      ok: false,
      truncated: false,
      error: extractSafeErrorMessage(
        adAccountsResult.reason,
        "Failed to retrieve Meta Ad Accounts."
      ),
    };
  }

  const discoveryComplete =
    pagesStatus.ok &&
    !pagesStatus.truncated &&
    adAccountsStatus.ok &&
    !adAccountsStatus.truncated;

  return {
    connectionId: connection.id,
    revision: connection.updatedAt.getTime(),
    businessDiscoveryMode: hasBusinessScope && businessesStatus.ok ? "full" : "derived",
    discoveryComplete,
    canSaveSelection: discoveryComplete,
    sources: {
      businesses: businessesStatus,
      pages: pagesStatus,
      adAccounts: adAccountsStatus,
    },
    businesses: Array.from(businessMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    pages,
    adAccounts,
  };
}

/**
 * Discovers Meta Businesses, Pages, and Ad Accounts for the scoped connection.
 * Strips all Page Access Tokens before returning to callers.
 */
export async function discoverMetaAssets(
  ownershipScope: MetaOwnershipScope
): Promise<MetaDiscoveryResult> {
  const internal = await discoverMetaAssetsInternal(ownershipScope);
  return {
    ...internal,
    pages: internal.pages.map((page) => {
      const { rawPageAccessToken: _omitted, ...safePage } = page;
      void _omitted;
      return safePage;
    }),
  };
}

/**
 * Validates and persists selected Meta Pages (with encrypted Page Access Tokens)
 * and Ad Accounts with completeness, readiness, and optimistic concurrency guards.
 */
export async function saveSelectedMetaAssets(
  currentUserId: string,
  ownershipScope: MetaOwnershipScope,
  rawInput: SaveMetaAssetsSelectionInput
) {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const input = saveMetaAssetsSelectionSchema.parse(rawInput);

  const selectedPageIds = Array.from(new Set(input.selectedPageIds));
  const selectedAdAccountIds = Array.from(new Set(input.selectedAdAccountIds));

  const internal = await discoverMetaAssetsInternal(scope);

  if (internal.revision !== input.expectedRevision) {
    throw new AppError(
      "Meta asset state changed while you were editing. Refresh discovery and try again.",
      409,
      "META_ASSETS_CONFLICT"
    );
  }

  if (internal.sources.pages.truncated || internal.sources.adAccounts.truncated) {
    throw new AppError(
      "Asset discovery was truncated at the maximum page limit. Saving is disabled to prevent accidental deselection.",
      409,
      "META_DISCOVERY_TRUNCATED"
    );
  }

  if (!internal.discoveryComplete) {
    throw new AppError(
      "Asset discovery is incomplete because Meta returned a partial failure. Refresh until discovery succeeds before saving.",
      409,
      "META_DISCOVERY_INCOMPLETE"
    );
  }

  const pageMap = new Map(internal.pages.map((p) => [p.externalId, p]));
  const adAccountMap = new Map(internal.adAccounts.map((a) => [a.externalId, a]));

  const persistableAssets: PersistableMetaAssetInput[] = [];

  for (const pageId of selectedPageIds) {
    const page = pageMap.get(pageId);
    if (!page) {
      throw new AppError(
        `Selected Facebook Page (${pageId}) was not found in Meta discovery.`,
        400,
        "META_ASSET_NOT_FOUND"
      );
    }
    if (!page.leadAdsEligible || !page.rawPageAccessToken) {
      throw new AppError(
        `Facebook Page "${page.name}" is not eligible for Lead Ads: ${page.leadAdsEligibilityReason ?? "Missing required permissions."}`,
        400,
        "META_ASSET_NOT_READY"
      );
    }

    const encryptedPageToken = encryptSecret(page.rawPageAccessToken);
    if (!encryptedPageToken) {
      throw new AppError(
        "Failed to encrypt Meta Page credentials.",
        500,
        "META_ENCRYPTION_FAILED"
      );
    }

    const metadataJson = JSON.stringify(
      metaAssetMetadataSchema.parse({
        category: page.category,
        tasks: page.tasks,
        accountStatus: null,
        disableReason: null,
        generalReady: page.generalReady,
        generalReadinessReason: page.generalReadinessReason,
        leadAdsEligible: page.leadAdsEligible,
        leadAdsEligibilityReason: page.leadAdsEligibilityReason,
        ...(page.persistedStatus === "connected" && page.webhookSubscription
          ? { webhookSubscription: page.webhookSubscription }
          : {}),
      })
    );

    persistableAssets.push({
      assetType: "page",
      externalAccountId: page.externalId,
      externalBusinessId: page.businessId,
      businessName: page.businessName,
      name: page.name,
      currency: "INR",
      timezone: "Asia/Kolkata",
      encryptedAccessToken: encryptedPageToken,
      metadataJson,
    });
  }

  for (const adAccountId of selectedAdAccountIds) {
    const account = adAccountMap.get(adAccountId);
    if (!account) {
      throw new AppError(
        `Selected Ad Account (${adAccountId}) was not found in Meta discovery.`,
        400,
        "META_ASSET_NOT_FOUND"
      );
    }
    if (!account.generalReady) {
      throw new AppError(
        `Ad Account "${account.name}" is not ready: ${account.generalReadinessReason ?? "Account is inactive."}`,
        400,
        "META_ASSET_NOT_READY"
      );
    }

    const metadataJson = JSON.stringify(
      metaAssetMetadataSchema.parse({
        category: null,
        tasks: account.userTasks,
        accountStatus: account.accountStatus,
        disableReason: account.disableReason,
        generalReady: account.generalReady,
        generalReadinessReason: account.generalReadinessReason,
        leadAdsEligible: null,
        leadAdsEligibilityReason: null,
      })
    );

    persistableAssets.push({
      assetType: "ad_account",
      externalAccountId: account.externalId,
      externalBusinessId: account.businessId,
      businessName: account.businessName,
      name: account.name,
      currency: account.currency,
      timezone: account.timezone,
      encryptedAccessToken: null,
      metadataJson,
    });
  }

  const syncResult = await syncSelectedMetaAssetsTransaction({
    connectionId: internal.connectionId,
    expectedRevision: input.expectedRevision,
    selectedAssets: persistableAssets,
  });

  await recordAuditLog({
    userId: currentUserId,
    action: "advertising:meta_assets_updated",
    entityType: "ad_platform_connections",
    entityId: internal.connectionId,
    newData: {
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      selectedPageIds,
      selectedAdAccountIds,
      connectedCount: syncResult.connectedCount,
      disconnectedCount: syncResult.disconnectedCount,
    },
  });

  logger.info(
    {
      event: "META_ASSETS_UPDATED",
      connectionId: internal.connectionId,
      pageCount: selectedPageIds.length,
      adAccountCount: selectedAdAccountIds.length,
      disconnectedCount: syncResult.disconnectedCount,
    },
    "Updated connected Meta Pages and Ad Accounts"
  );

  return {
    revision: syncResult.revision,
    connectedCount: syncResult.connectedCount,
    disconnectedCount: syncResult.disconnectedCount,
  };
}
