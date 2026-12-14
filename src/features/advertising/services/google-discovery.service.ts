import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { GOOGLE_ADS_PROBE_CONCURRENCY } from "../constants/google.constants";
import {
  discoverMccCustomerClients,
  GoogleAdsApiError,
  listAccessibleGoogleCustomers,
  probeGoogleChildCustomer,
  type GoogleAdsClientAuthContext,
} from "../providers/google/google-ads.client";
import {
  formatGoogleCustomerId,
  googleAccountMetadataSchema,
  saveGoogleAccountsSelectionSchema,
  type GoogleCustomerStatus,
  type NormalizedGoogleCustomerClient,
  type NormalizedGoogleCustomerProbe,
  type SaveGoogleAccountsSelectionInput,
} from "../schemas/google-discovery.schema";
import {
  googleConnectionMetadataSchema,
  googleOwnershipScopeSchema,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";
import {
  findGoogleConnection,
  markGoogleConnectionStatus,
  updateGoogleConnectionMetadataPatch,
} from "../repositories/google-connection.repository";
import {
  findGoogleAccountsByConnection,
  parseGoogleAccountMetadataSafe,
  syncSelectedGoogleAccountsTransaction,
  updatePersistedGoogleAccountsVerification,
  type PersistableGoogleAccountInput,
} from "../repositories/google-account.repository";
import {
  getGoogleOAuthConfig,
  getValidGoogleAccessToken,
  type GoogleOAuthDeps,
} from "./google-oauth.service";

export interface GoogleMccVerificationDto {
  customerId: string;
  formattedCustomerId: string;
  descriptiveName: string;
  currencyCode: string;
  timeZone: string;
  status: GoogleCustomerStatus;
  testAccount: boolean;
  verified: boolean;
  verifiedAt: number;
  directAccessible: boolean;
}

export interface DiscoveredGoogleChildAccountDto {
  externalAccountId: string;
  formattedAccountId: string;
  resourceName: string;
  name: string;
  currency: string;
  timezone: string;
  level: number;
  manager: boolean;
  accountStatus: GoogleCustomerStatus;
  testAccount: boolean;
  directAccessible: boolean;
  accessibleViaMcc: boolean;
  selectable: boolean;
  unselectableReason: string | null;
  isSelected: boolean;
  persistedStatus: string | null;
  lastVerifiedAt: number | null;
  accessibilityError: string | null;
}

export interface GoogleDiscoveryResult {
  connectionId: string;
  revision: number;
  discoveryComplete: boolean;
  canSaveSelection: boolean;
  truncated: boolean;
  mcc: GoogleMccVerificationDto;
  accounts: DiscoveredGoogleChildAccountDto[];
  summary: {
    totalDiscovered: number;
    selectableCount: number;
    selectedCount: number;
    subMccCount: number;
    inactiveCount: number;
  };
}

export interface GoogleAccountVerificationResultItem {
  externalAccountId: string;
  formattedAccountId: string;
  name: string;
  accessible: boolean;
  accountStatus: GoogleCustomerStatus | null;
  errorMessage: string | null;
}

function evaluateChildAccountEligibility(row: NormalizedGoogleCustomerClient): {
  selectable: boolean;
  unselectableReason: string | null;
} {
  if (row.manager) {
    return {
      selectable: false,
      unselectableReason:
        "Sub-manager (Sub-MCC) account cannot be selected directly; select its child advertising accounts instead.",
    };
  }
  if (row.status !== "ENABLED") {
    return {
      selectable: false,
      unselectableReason: `Account status is ${row.status}. Only ENABLED advertising accounts can be connected.`,
    };
  }
  return {
    selectable: true,
    unselectableReason: null,
  };
}

async function runWithGoogleAuthRetry<T>(
  scope: GoogleOwnershipScope,
  connectionId: string,
  operation: (auth: GoogleAdsClientAuthContext) => Promise<T>,
  deps?: GoogleOAuthDeps
): Promise<{ result: T; auth: GoogleAdsClientAuthContext }> {
  const config = getGoogleOAuthConfig();

  const buildAuth = (accessToken: string): GoogleAdsClientAuthContext => ({
    apiVersion: config.GOOGLE_ADS_API_VERSION,
    accessToken,
    developerToken: config.GOOGLE_ADS_DEVELOPER_TOKEN,
  });

  const firstToken = await getValidGoogleAccessToken(scope, { forceRefresh: false }, deps);
  try {
    const auth = buildAuth(firstToken);
    const result = await operation(auth);
    return { result, auth };
  } catch (error) {
    if (error instanceof GoogleAdsApiError && error.isUnauthenticated) {
      const refreshedToken = await getValidGoogleAccessToken(
        scope,
        { forceRefresh: true },
        deps
      );
      try {
        const refreshedAuth = buildAuth(refreshedToken);
        const retriedResult = await operation(refreshedAuth);
        return { result: retriedResult, auth: refreshedAuth };
      } catch (retryError) {
        if (retryError instanceof GoogleAdsApiError && retryError.isUnauthenticated) {
          await markGoogleConnectionStatus({
            connectionId,
            ownershipScope: scope,
            status: "expired",
            errorMessage:
              "Google Ads rejected the refreshed OAuth token. Please reconnect Google Ads.",
          });
          throw new AppError(
            "Google Ads rejected the OAuth token. Please reconnect Google Ads.",
            401,
            "GOOGLE_CONSENT_REVOKED"
          );
        }
        throw retryError;
      }
    }
    throw error;
  }
}

async function discoverGoogleAccountsInternal(
  ownershipScope: GoogleOwnershipScope,
  options: { skipMetadataWrite: boolean },
  deps?: GoogleOAuthDeps
): Promise<{
  discovery: GoogleDiscoveryResult;
  auth: GoogleAdsClientAuthContext;
}> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);

  if (!connection || connection.status === "disconnected" || !connection.accessToken) {
    throw new AppError(
      "Google Ads is not connected. Connect Google Ads via OAuth before discovering accounts.",
      400,
      "GOOGLE_NOT_CONNECTED"
    );
  }

  const config = getGoogleOAuthConfig();
  const mccCustomerId = config.GOOGLE_ADS_MCC_CUSTOMER_ID;

  let storedMccId: string | null = null;
  if (connection.metadata) {
    try {
      const parsedMeta = googleConnectionMetadataSchema.safeParse(
        JSON.parse(connection.metadata)
      );
      if (parsedMeta.success) {
        storedMccId = parsedMeta.data.mccCustomerId;
      }
    } catch {
      storedMccId = null;
    }
  }

  if (storedMccId && storedMccId !== mccCustomerId) {
    const mismatchMsg = `Configured GOOGLE_ADS_MCC_CUSTOMER_ID (${formatGoogleCustomerId(mccCustomerId)}) differs from connected MCC (${formatGoogleCustomerId(storedMccId)}). Please reconnect Google Ads.`;
    if (!options.skipMetadataWrite) {
      await updateGoogleConnectionMetadataPatch({
        connectionId: connection.id,
        ownershipScope: scope,
        metadataPatch: { mccVerificationError: mismatchMsg },
      });
    }
    throw new AppError(mismatchMsg, 409, "GOOGLE_MCC_MISMATCH");
  }

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  let accessibleResult: { resourceNames: string[]; customerIds: string[] };
  let mccClientsResult: {
    items: NormalizedGoogleCustomerClient[];
    truncated: boolean;
    pagesFetched: number;
  };
  let activeAuth: GoogleAdsClientAuthContext;

  try {
    const executed = await runWithGoogleAuthRetry(
      scope,
      connection.id,
      async (auth) => {
        const [accessible, mccClients] = await Promise.all([
          listAccessibleGoogleCustomers(auth, deps?.fetchFn),
          discoverMccCustomerClients({ ...auth, mccCustomerId }, deps?.fetchFn),
        ]);
        return { accessible, mccClients };
      },
      deps
    );
    accessibleResult = executed.result.accessible;
    mccClientsResult = executed.result.mccClients;
    activeAuth = executed.auth;
  } catch (error) {
    if (
      error instanceof GoogleAdsApiError &&
      (error.isPermissionDenied || error.isAccessLevelError)
    ) {
      if (!options.skipMetadataWrite) {
        await updateGoogleConnectionMetadataPatch({
          connectionId: connection.id,
          ownershipScope: scope,
          metadataPatch: {
            mccVerificationError: error.message,
          },
        });
      }
      await recordAuditLog({
        userId: connection.connectedById,
        action: "advertising:google_mcc_verification_failed",
        entityType: "ad_platform_connections",
        entityId: connection.id,
        newData: {
          ownershipType: scope.ownershipType,
          customerId: scope.customerId,
          mccCustomerId,
          errorCode: error.errorCode,
        },
      });
    }
    throw error;
  }

  const accessibleIdSet = new Set(accessibleResult.customerIds);

  // Locate level=0 root MCC row; never treat a non-manager account as an MCC.
  const mccRootRow =
    mccClientsResult.items.find(
      (row) => row.level === 0 && row.id === mccCustomerId
    ) ?? mccClientsResult.items.find((row) => row.id === mccCustomerId);

  if (!mccRootRow) {
    const missingMsg = `Configured MCC ${formatGoogleCustomerId(mccCustomerId)} was not returned in Google Ads customer_client hierarchy.`;
    if (!options.skipMetadataWrite) {
      await updateGoogleConnectionMetadataPatch({
        connectionId: connection.id,
        ownershipScope: scope,
        metadataPatch: { mccVerificationError: missingMsg },
      });
    }
    throw new AppError(missingMsg, 400, "GOOGLE_MCC_INVALID");
  }

  if (!mccRootRow.manager) {
    const notMccMsg = `Customer ID ${formatGoogleCustomerId(mccCustomerId)} is a standard advertising account, not a Manager Account (MCC). Configure an MCC ID in GOOGLE_ADS_MCC_CUSTOMER_ID.`;
    if (!options.skipMetadataWrite) {
      await updateGoogleConnectionMetadataPatch({
        connectionId: connection.id,
        ownershipScope: scope,
        metadataPatch: { mccVerificationError: notMccMsg },
      });
    }
    throw new AppError(notMccMsg, 400, "GOOGLE_MCC_INVALID");
  }

  // Deduplicate subordinate accounts (level >= 1), preserving shallowest hierarchy level.
  const childById = new Map<string, NormalizedGoogleCustomerClient>();
  for (const row of mccClientsResult.items) {
    if (row.id === mccCustomerId || row.level === 0) {
      continue;
    }
    const existing = childById.get(row.id);
    if (!existing || row.level < existing.level) {
      childById.set(row.id, row);
    }
  }

  const persistedRows = await findGoogleAccountsByConnection(connection.id);
  const persistedById = new Map(persistedRows.map((r) => [r.externalAccountId, r]));

  const discoveredAccounts: DiscoveredGoogleChildAccountDto[] = Array.from(childById.values())
    .map((row) => {
      const eligibility = evaluateChildAccountEligibility(row);
      const persisted = persistedById.get(row.id);
      const persistedMeta = parseGoogleAccountMetadataSafe(persisted?.metadata ?? null);
      const isSelected =
        persisted?.status === "connected" || persisted?.status === "active";

      return {
        externalAccountId: row.id,
        formattedAccountId: formatGoogleCustomerId(row.id),
        resourceName: row.resourceName,
        name: row.descriptiveName,
        currency: row.currencyCode,
        timezone: row.timeZone,
        level: row.level,
        manager: row.manager,
        accountStatus: row.status,
        testAccount: row.testAccount,
        directAccessible: accessibleIdSet.has(row.id),
        accessibleViaMcc: true,
        selectable: eligibility.selectable,
        unselectableReason: eligibility.unselectableReason,
        isSelected,
        persistedStatus: persisted?.status ?? null,
        lastVerifiedAt: persistedMeta?.lastVerifiedAt ?? null,
        accessibilityError: persistedMeta?.accessibilityError ?? null,
      };
    })
    .sort((a, b) => {
      if (a.selectable !== b.selectable) return a.selectable ? -1 : 1;
      if (a.level !== b.level) return a.level - b.level;
      return a.name.localeCompare(b.name);
    });

  let effectiveRevision = connection.updatedAt.getTime();
  if (!options.skipMetadataWrite) {
    const updatedConn = await updateGoogleConnectionMetadataPatch({
      connectionId: connection.id,
      ownershipScope: scope,
      metadataPatch: {
        mccDescriptiveName: mccRootRow.descriptiveName,
        mccVerifiedAt: now,
        mccVerificationError: null,
      },
    });
    if (updatedConn) {
      effectiveRevision = updatedConn.updatedAt.getTime();
    }
  }

  const selectableCount = discoveredAccounts.filter((a) => a.selectable).length;
  const selectedCount = discoveredAccounts.filter((a) => a.isSelected).length;
  const subMccCount = discoveredAccounts.filter((a) => a.manager).length;
  const inactiveCount = discoveredAccounts.filter(
    (a) => !a.manager && a.accountStatus !== "ENABLED"
  ).length;

  const discoveryComplete = !mccClientsResult.truncated;

  return {
    discovery: {
      connectionId: connection.id,
      revision: effectiveRevision,
      discoveryComplete,
      canSaveSelection: discoveryComplete,
      truncated: mccClientsResult.truncated,
      mcc: {
        customerId: mccCustomerId,
        formattedCustomerId: formatGoogleCustomerId(mccCustomerId),
        descriptiveName: mccRootRow.descriptiveName,
        currencyCode: mccRootRow.currencyCode,
        timeZone: mccRootRow.timeZone,
        status: mccRootRow.status,
        testAccount: mccRootRow.testAccount,
        verified: true,
        verifiedAt: now,
        directAccessible: accessibleIdSet.has(mccCustomerId),
      },
      accounts: discoveredAccounts,
      summary: {
        totalDiscovered: discoveredAccounts.length,
        selectableCount,
        selectedCount,
        subMccCount,
        inactiveCount,
      },
    },
    auth: activeAuth,
  };
}

/**
 * Verifies the connected Google Ads MCC and discovers all child advertising accounts.
 */
export async function discoverGoogleAccounts(
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<GoogleDiscoveryResult> {
  const { discovery } = await discoverGoogleAccountsInternal(
    ownershipScope,
    { skipMetadataWrite: false },
    deps
  );
  return discovery;
}

async function probeSelectedChildAccountsInBatches(
  accountIds: string[],
  mccCustomerId: string,
  auth: GoogleAdsClientAuthContext,
  fetchFn?: GoogleOAuthDeps["fetchFn"]
): Promise<Map<string, NormalizedGoogleCustomerProbe>> {
  const results = new Map<string, NormalizedGoogleCustomerProbe>();

  for (let i = 0; i < accountIds.length; i += GOOGLE_ADS_PROBE_CONCURRENCY) {
    const batch = accountIds.slice(i, i + GOOGLE_ADS_PROBE_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (childCustomerId) => {
        try {
          const probed = await probeGoogleChildCustomer(
            { ...auth, mccCustomerId, childCustomerId },
            fetchFn
          );
          return { childCustomerId, probed };
        } catch (error) {
          const reason =
            error instanceof AppError
              ? error.message
              : "Account could not be accessed via the connected MCC.";
          const errorCode =
            error instanceof AppError ? error.errorCode : "GOOGLE_ACCOUNT_INACCESSIBLE";
          const statusCode = error instanceof AppError ? error.statusCode : 403;
          throw new AppError(
            `Child account ${formatGoogleCustomerId(childCustomerId)} failed accessibility verification: ${reason}`,
            statusCode,
            errorCode
          );
        }
      })
    );

    for (const item of batchResults) {
      if (item.probed.manager) {
        throw new AppError(
          `Account ${formatGoogleCustomerId(item.childCustomerId)} is a manager account (MCC) and cannot be connected as a child advertising account.`,
          400,
          "GOOGLE_ACCOUNT_NOT_ELIGIBLE"
        );
      }
      if (item.probed.status !== "ENABLED") {
        throw new AppError(
          `Child account ${formatGoogleCustomerId(item.childCustomerId)} is ${item.probed.status} and cannot be connected.`,
          400,
          "GOOGLE_ACCOUNT_NOT_ELIGIBLE"
        );
      }
      results.set(item.childCustomerId, item.probed);
    }
  }

  return results;
}

/**
 * Validates selected Google child accounts (including live per-account API probes)
 * and persists selections atomically with optimistic concurrency control.
 */
export async function saveSelectedGoogleAccounts(
  currentUserId: string,
  ownershipScope: GoogleOwnershipScope,
  rawInput: SaveGoogleAccountsSelectionInput,
  deps?: GoogleOAuthDeps
) {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const input = saveGoogleAccountsSelectionSchema.parse(rawInput);
  const selectedAccountIds = Array.from(new Set(input.selectedAccountIds));

  const config = getGoogleOAuthConfig();
  if (selectedAccountIds.includes(config.GOOGLE_ADS_MCC_CUSTOMER_ID)) {
    throw new AppError(
      "Manager Account (MCC) ID cannot be saved as a child advertising account.",
      400,
      "GOOGLE_MCC_AS_CHILD_FORBIDDEN"
    );
  }

  const { discovery, auth } = await discoverGoogleAccountsInternal(
    scope,
    { skipMetadataWrite: true },
    deps
  );

  if (discovery.revision !== input.expectedRevision) {
    throw new AppError(
      "Google account state changed while you were editing. Refresh discovery and try again.",
      409,
      "GOOGLE_ACCOUNTS_CONFLICT"
    );
  }

  if (discovery.truncated || !discovery.discoveryComplete) {
    throw new AppError(
      "Account discovery was truncated at the maximum page limit. Saving is disabled to prevent accidental deselection.",
      409,
      "GOOGLE_DISCOVERY_TRUNCATED"
    );
  }

  const discoveredById = new Map(
    discovery.accounts.map((account) => [account.externalAccountId, account])
  );

  for (const accountId of selectedAccountIds) {
    const discovered = discoveredById.get(accountId);
    if (!discovered) {
      throw new AppError(
        `Selected Google Ads account (${formatGoogleCustomerId(accountId)}) was not found under MCC ${discovery.mcc.formattedCustomerId}.`,
        400,
        "GOOGLE_ACCOUNT_NOT_FOUND"
      );
    }
    if (!discovered.selectable) {
      throw new AppError(
        `Account "${discovered.name}" (${discovered.formattedAccountId}) cannot be selected: ${discovered.unselectableReason ?? "Account is not eligible."}`,
        400,
        "GOOGLE_ACCOUNT_NOT_ELIGIBLE"
      );
    }
  }

  const probedById = await probeSelectedChildAccountsInBatches(
    selectedAccountIds,
    discovery.mcc.customerId,
    auth,
    deps?.fetchFn
  );

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  const persistableAccounts: PersistableGoogleAccountInput[] = selectedAccountIds.map(
    (accountId) => {
      const discovered = discoveredById.get(accountId)!;
      const probed = probedById.get(accountId)!;

      const metadataJson = JSON.stringify(
        googleAccountMetadataSchema.parse({
          resourceName: discovered.resourceName,
          mccCustomerId: discovery.mcc.customerId,
          level: discovered.level,
          manager: false,
          accountStatus: probed.status,
          testAccount: probed.testAccount,
          directAccessible: discovered.directAccessible,
          accessibleViaMcc: true,
          lastVerifiedAt: now,
          accessibilityError: null,
        })
      );

      return {
        externalAccountId: accountId,
        externalBusinessId: discovery.mcc.customerId,
        businessName: discovery.mcc.descriptiveName,
        name: probed.descriptiveName || discovered.name,
        currency: probed.currencyCode || discovered.currency,
        timezone: probed.timeZone || discovered.timezone,
        metadataJson,
      };
    }
  );

  const syncResult = await syncSelectedGoogleAccountsTransaction({
    connectionId: discovery.connectionId,
    expectedRevision: input.expectedRevision,
    connectionMetadataPatch: {
      mccDescriptiveName: discovery.mcc.descriptiveName,
      mccVerifiedAt: now,
      mccVerificationError: null,
    },
    selectedAccounts: persistableAccounts,
  });

  await recordAuditLog({
    userId: currentUserId,
    action: "advertising:google_accounts_updated",
    entityType: "ad_platform_connections",
    entityId: discovery.connectionId,
    newData: {
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      mccCustomerId: discovery.mcc.customerId,
      selectedAccountIds,
      connectedCount: syncResult.connectedCount,
      disconnectedCount: syncResult.disconnectedCount,
    },
  });

  logger.info(
    {
      event: "GOOGLE_ACCOUNTS_UPDATED",
      connectionId: discovery.connectionId,
      mccCustomerId: discovery.mcc.customerId,
      selectedCount: selectedAccountIds.length,
      disconnectedCount: syncResult.disconnectedCount,
    },
    "Updated connected Google Ads child accounts"
  );

  return {
    revision: syncResult.revision,
    connectedCount: syncResult.connectedCount,
    disconnectedCount: syncResult.disconnectedCount,
    verifiedAccounts: persistableAccounts.map((a) => ({
      externalAccountId: a.externalAccountId,
      formattedAccountId: formatGoogleCustomerId(a.externalAccountId),
      name: a.name,
      currency: a.currency,
      timezone: a.timezone,
    })),
  };
}

/**
 * Re-verifies MCC access and probes all currently connected Google child accounts.
 */
export async function verifyConnectedGoogleAccounts(
  currentUserId: string,
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<{
  mcc: GoogleMccVerificationDto;
  verifiedCount: number;
  failedCount: number;
  results: GoogleAccountVerificationResultItem[];
}> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const { discovery, auth } = await discoverGoogleAccountsInternal(
    scope,
    { skipMetadataWrite: false },
    deps
  );

  const persistedRows = await findGoogleAccountsByConnection(discovery.connectionId);
  const connectedRows = persistedRows.filter(
    (r) => r.status === "connected" || r.status === "active"
  );

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  const discoveredById = new Map(
    discovery.accounts.map((a) => [a.externalAccountId, a])
  );
  const results: GoogleAccountVerificationResultItem[] = [];
  const metadataUpdates: Array<{
    accountId: string;
    name?: string;
    currency?: string;
    timezone?: string;
    metadataJson: string;
  }> = [];

  for (let i = 0; i < connectedRows.length; i += GOOGLE_ADS_PROBE_CONCURRENCY) {
    const batch = connectedRows.slice(i, i + GOOGLE_ADS_PROBE_CONCURRENCY);
    await Promise.all(
      batch.map(async (row) => {
        const existingMeta = parseGoogleAccountMetadataSafe(row.metadata);
        const discovered = discoveredById.get(row.externalAccountId);

        try {
          const probed = await probeGoogleChildCustomer(
            {
              ...auth,
              mccCustomerId: discovery.mcc.customerId,
              childCustomerId: row.externalAccountId,
            },
            deps?.fetchFn
          );

          const accessible = !probed.manager && probed.status === "ENABLED";
          const errorMessage = !accessible
            ? probed.manager
              ? "Account is a manager account (MCC)."
              : `Account status is ${probed.status}.`
            : null;

          metadataUpdates.push({
            accountId: row.id,
            name: probed.descriptiveName,
            currency: probed.currencyCode,
            timezone: probed.timeZone,
            metadataJson: JSON.stringify(
              googleAccountMetadataSchema.parse({
                resourceName:
                  existingMeta?.resourceName ?? `customers/${row.externalAccountId}`,
                mccCustomerId: discovery.mcc.customerId,
                level: discovered?.level ?? existingMeta?.level ?? 1,
                manager: probed.manager,
                accountStatus: probed.status,
                testAccount: probed.testAccount,
                directAccessible:
                  discovered?.directAccessible ?? existingMeta?.directAccessible ?? false,
                accessibleViaMcc: true,
                lastVerifiedAt: now,
                accessibilityError: errorMessage,
              })
            ),
          });

          results.push({
            externalAccountId: row.externalAccountId,
            formattedAccountId: formatGoogleCustomerId(row.externalAccountId),
            name: probed.descriptiveName,
            accessible,
            accountStatus: probed.status,
            errorMessage,
          });
        } catch (error) {
          const errorMessage =
            error instanceof AppError
              ? error.message
              : "Failed to verify child account accessibility.";

          metadataUpdates.push({
            accountId: row.id,
            metadataJson: JSON.stringify(
              googleAccountMetadataSchema.parse({
                resourceName:
                  existingMeta?.resourceName ?? `customers/${row.externalAccountId}`,
                mccCustomerId: discovery.mcc.customerId,
                level: discovered?.level ?? existingMeta?.level ?? 1,
                manager: existingMeta?.manager ?? false,
                accountStatus:
                  discovered?.accountStatus ?? existingMeta?.accountStatus ?? "UNKNOWN",
                testAccount: discovered?.testAccount ?? existingMeta?.testAccount ?? false,
                directAccessible:
                  discovered?.directAccessible ?? existingMeta?.directAccessible ?? false,
                accessibleViaMcc: Boolean(discovered),
                lastVerifiedAt: now,
                accessibilityError: errorMessage,
              })
            ),
          });

          results.push({
            externalAccountId: row.externalAccountId,
            formattedAccountId: formatGoogleCustomerId(row.externalAccountId),
            name: row.name,
            accessible: false,
            accountStatus: discovered?.accountStatus ?? existingMeta?.accountStatus ?? null,
            errorMessage,
          });
        }
      })
    );
  }

  await updatePersistedGoogleAccountsVerification({
    connectionId: discovery.connectionId,
    updates: metadataUpdates,
  });

  const verifiedCount = results.filter((r) => r.accessible).length;
  const failedCount = results.length - verifiedCount;

  await recordAuditLog({
    userId: currentUserId,
    action: "advertising:google_mcc_verified",
    entityType: "ad_platform_connections",
    entityId: discovery.connectionId,
    newData: {
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      mccCustomerId: discovery.mcc.customerId,
      verifiedCount,
      failedCount,
    },
  });

  return {
    mcc: discovery.mcc,
    verifiedCount,
    failedCount,
    results,
  };
}
