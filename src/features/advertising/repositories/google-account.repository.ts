import crypto from "crypto";
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformAccounts, adPlatformConnections } from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import {
  googleConnectionMetadataSchema,
  googleOwnershipScopeSchema,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";
import {
  googleAccountMetadataSchema,
  type GoogleCustomerStatus,
} from "../schemas/google-discovery.schema";
import { mergeJsonMetadata } from "./google-connection.repository";

export interface SafeGoogleAccountRecord {
  id: string;
  connectionId: string;
  platform: "meta" | "google";
  assetType: "ad_account" | "page";
  externalAccountId: string;
  externalBusinessId: string | null;
  businessName: string | null;
  name: string;
  currency: string;
  timezone: string;
  status: string;
  metadata: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedGoogleAccountsSummary {
  mccCustomerId: string | null;
  mccDescriptiveName: string | null;
  mccVerifiedAt: number | null;
  mccVerificationError: string | null;
  accounts: Array<{
    id: string;
    externalAccountId: string;
    name: string;
    currency: string;
    timezone: string;
    mccCustomerId: string | null;
    mccName: string | null;
    accountStatus: GoogleCustomerStatus | null;
    level: number | null;
    testAccount: boolean;
    lastVerifiedAt: number | null;
    accessibilityError: string | null;
  }>;
}

/**
 * Lists all persisted Google child accounts for a connection without ever selecting accessToken.
 */
export async function findGoogleAccountsByConnection(
  connectionId: string
): Promise<SafeGoogleAccountRecord[]> {
  return await db
    .select({
      id: adPlatformAccounts.id,
      connectionId: adPlatformAccounts.connectionId,
      platform: adPlatformAccounts.platform,
      assetType: adPlatformAccounts.assetType,
      externalAccountId: adPlatformAccounts.externalAccountId,
      externalBusinessId: adPlatformAccounts.externalBusinessId,
      businessName: adPlatformAccounts.businessName,
      name: adPlatformAccounts.name,
      currency: adPlatformAccounts.currency,
      timezone: adPlatformAccounts.timezone,
      status: adPlatformAccounts.status,
      metadata: adPlatformAccounts.metadata,
      createdAt: adPlatformAccounts.createdAt,
      updatedAt: adPlatformAccounts.updatedAt,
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
}

export function parseGoogleAccountMetadataSafe(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = googleAccountMetadataSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Returns connected Google MCC & child account summary for UI cards and read-only views.
 */
export async function findConnectedGoogleAccountsSummary(
  ownershipScope: GoogleOwnershipScope
): Promise<ConnectedGoogleAccountsSummary> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);

  const connectionWhere =
    scope.ownershipType === "ahs"
      ? and(
          eq(adPlatformConnections.platform, "google"),
          eq(adPlatformConnections.ownershipType, "ahs"),
          isNull(adPlatformConnections.customerId)
        )
      : and(
          eq(adPlatformConnections.platform, "google"),
          eq(adPlatformConnections.ownershipType, "client"),
          eq(adPlatformConnections.customerId, scope.customerId)
        );

  const [connection] = await db
    .select({
      id: adPlatformConnections.id,
      status: adPlatformConnections.status,
      metadata: adPlatformConnections.metadata,
    })
    .from(adPlatformConnections)
    .where(connectionWhere)
    .limit(1);

  if (!connection) {
    return {
      mccCustomerId: null,
      mccDescriptiveName: null,
      mccVerifiedAt: null,
      mccVerificationError: null,
      accounts: [],
    };
  }

  let mccCustomerId: string | null = null;
  let mccDescriptiveName: string | null = null;
  let mccVerifiedAt: number | null = null;
  let mccVerificationError: string | null = null;

  if (connection.metadata) {
    try {
      const parsedMeta = googleConnectionMetadataSchema.safeParse(JSON.parse(connection.metadata));
      if (parsedMeta.success) {
        mccCustomerId = parsedMeta.data.mccCustomerId;
        mccDescriptiveName = parsedMeta.data.mccDescriptiveName ?? null;
        mccVerifiedAt = parsedMeta.data.mccVerifiedAt ?? null;
        mccVerificationError = parsedMeta.data.mccVerificationError ?? null;
      }
    } catch {
      mccCustomerId = null;
    }
  }

  const rows = await db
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
        eq(adPlatformAccounts.connectionId, connection.id),
        eq(adPlatformAccounts.platform, "google"),
        eq(adPlatformAccounts.assetType, "ad_account"),
        inArray(adPlatformAccounts.status, ["connected", "active"])
      )
    )
    .orderBy(adPlatformAccounts.name);

  return {
    mccCustomerId,
    mccDescriptiveName,
    mccVerifiedAt,
    mccVerificationError,
    accounts: rows.map((row) => {
      const meta = parseGoogleAccountMetadataSafe(row.metadata);
      return {
        id: row.id,
        externalAccountId: row.externalAccountId,
        name: row.name,
        currency: row.currency,
        timezone: row.timezone,
        mccCustomerId: row.externalBusinessId,
        mccName: row.businessName,
        accountStatus: meta?.accountStatus ?? null,
        level: meta?.level ?? null,
        testAccount: meta?.testAccount ?? false,
        lastVerifiedAt: meta?.lastVerifiedAt ?? null,
        accessibilityError: meta?.accessibilityError ?? null,
      };
    }),
  };
}

export interface PersistableGoogleAccountInput {
  externalAccountId: string;
  externalBusinessId: string;
  businessName: string;
  name: string;
  currency: string;
  timezone: string;
  metadataJson: string;
}

export interface SyncSelectedGoogleAccountsInput {
  connectionId: string;
  expectedRevision: number;
  connectionMetadataPatch: Record<string, unknown>;
  selectedAccounts: PersistableGoogleAccountInput[];
}

/**
 * Atomically updates selected Google child accounts inside a transaction with optimistic concurrency.
 * Preserves existing row IDs and marks deselected accounts as disconnected without deleting history.
 */
export async function syncSelectedGoogleAccountsTransaction(
  input: SyncSelectedGoogleAccountsInput
): Promise<{ revision: number; connectedCount: number; disconnectedCount: number }> {
  const expectedDate = new Date(input.expectedRevision);
  const nextRevisionMs = Math.max(Date.now(), input.expectedRevision + 1);
  const now = new Date(nextRevisionMs);

  return await db.transaction(async (tx) => {
    const [existingConn] = await tx
      .select({
        id: adPlatformConnections.id,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(
        and(
          eq(adPlatformConnections.id, input.connectionId),
          eq(adPlatformConnections.updatedAt, expectedDate)
        )
      )
      .limit(1);

    if (!existingConn) {
      throw new AppError(
        "Google account selections were modified by another session. Refresh discovery and try again.",
        409,
        "GOOGLE_ACCOUNTS_CONFLICT"
      );
    }

    const mergedConnMetadata = mergeJsonMetadata(
      existingConn.metadata,
      input.connectionMetadataPatch
    );

    const bumped = await tx
      .update(adPlatformConnections)
      .set({
        updatedAt: now,
        metadata: mergedConnMetadata,
      })
      .where(
        and(
          eq(adPlatformConnections.id, input.connectionId),
          eq(adPlatformConnections.updatedAt, expectedDate)
        )
      )
      .returning({ id: adPlatformConnections.id });

    if (bumped.length !== 1) {
      throw new AppError(
        "Google account selections were modified by another session. Refresh discovery and try again.",
        409,
        "GOOGLE_ACCOUNTS_CONFLICT"
      );
    }

    for (const account of input.selectedAccounts) {
      await tx
        .insert(adPlatformAccounts)
        .values({
          id: crypto.randomUUID(),
          connectionId: input.connectionId,
          platform: "google",
          assetType: "ad_account",
          externalAccountId: account.externalAccountId,
          externalBusinessId: account.externalBusinessId,
          businessName: account.businessName,
          name: account.name,
          currency: account.currency,
          timezone: account.timezone,
          status: "connected",
          accessToken: null,
          metadata: account.metadataJson,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            adPlatformAccounts.connectionId,
            adPlatformAccounts.platform,
            adPlatformAccounts.assetType,
            adPlatformAccounts.externalAccountId,
          ],
          set: {
            externalBusinessId: account.externalBusinessId,
            businessName: account.businessName,
            name: account.name,
            currency: account.currency,
            timezone: account.timezone,
            status: "connected",
            accessToken: null,
            metadata: account.metadataJson,
            updatedAt: now,
          },
        });
    }

    const selectedIds = input.selectedAccounts.map((a) => a.externalAccountId);
    const disconnectWhere =
      selectedIds.length > 0
        ? and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "google"),
            eq(adPlatformAccounts.assetType, "ad_account"),
            inArray(adPlatformAccounts.status, ["connected", "active"]),
            notInArray(adPlatformAccounts.externalAccountId, selectedIds)
          )
        : and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "google"),
            eq(adPlatformAccounts.assetType, "ad_account"),
            inArray(adPlatformAccounts.status, ["connected", "active"])
          );

    const disconnectedRows = await tx
      .update(adPlatformAccounts)
      .set({
        status: "disconnected",
        accessToken: null,
        updatedAt: now,
      })
      .where(disconnectWhere)
      .returning({ id: adPlatformAccounts.id });

    return {
      revision: nextRevisionMs,
      connectedCount: input.selectedAccounts.length,
      disconnectedCount: disconnectedRows.length,
    };
  });
}

/**
 * Updates verification metadata on persisted Google child accounts after a re-verify check.
 */
export async function updatePersistedGoogleAccountsVerification(input: {
  connectionId: string;
  updates: Array<{
    accountId: string;
    name?: string;
    currency?: string;
    timezone?: string;
    metadataJson: string;
  }>;
}) {
  if (input.updates.length === 0) return;

  const now = new Date();
  await db.transaction(async (tx) => {
    for (const item of input.updates) {
      await tx
        .update(adPlatformAccounts)
        .set({
          ...(item.name ? { name: item.name } : {}),
          ...(item.currency ? { currency: item.currency } : {}),
          ...(item.timezone ? { timezone: item.timezone } : {}),
          metadata: item.metadataJson,
          updatedAt: now,
        })
        .where(
          and(
            eq(adPlatformAccounts.id, item.accountId),
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "google")
          )
        );
    }
  });
}
