import crypto from "crypto";
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformAccounts, adPlatformConnections } from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import {
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import { mergeMetaPageWebhookMetadata } from "./meta-webhook.repository";

export interface SafeMetaAccountRecord {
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

/**
 * Lists all persisted Meta assets for a connection without ever selecting accessToken.
 */
export async function findMetaAssetsByConnection(
  connectionId: string
): Promise<SafeMetaAccountRecord[]> {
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
        eq(adPlatformAccounts.platform, "meta")
      )
    )
    .orderBy(adPlatformAccounts.name);
}

export interface ConnectedMetaAssetsSummary {
  businesses: Array<{ id: string; name: string }>;
  pages: Array<{
    id: string;
    externalAccountId: string;
    name: string;
    businessId: string | null;
    businessName: string | null;
    webhookSubscriptionStatus: string | null;
  }>;
  adAccounts: Array<{
    id: string;
    externalAccountId: string;
    name: string;
    currency: string;
    timezone: string;
    businessId: string | null;
    businessName: string | null;
    accountStatusLabel: string | null;
  }>;
}

function parseSafeAssetMetaFields(raw: string | null): {
  webhookSubscriptionStatus: string | null;
  accountStatusLabel: string | null;
} {
  if (!raw) {
    return { webhookSubscriptionStatus: null, accountStatusLabel: null };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const webhookSub = parsed?.webhookSubscription as Record<string, unknown> | undefined;
    const webhookSubscriptionStatus =
      webhookSub && typeof webhookSub.status === "string" ? webhookSub.status : null;
    const accountStatusLabel =
      typeof parsed?.accountStatusLabel === "string" ? parsed.accountStatusLabel : null;
    return { webhookSubscriptionStatus, accountStatusLabel };
  } catch {
    return { webhookSubscriptionStatus: null, accountStatusLabel: null };
  }
}

/**
 * Returns connected Meta asset summary for UI cards, scoped explicitly by ownership.
 */
export async function findConnectedMetaAssetsSummary(
  ownershipScope: MetaOwnershipScope
): Promise<ConnectedMetaAssetsSummary> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);

  const connectionWhere =
    scope.ownershipType === "ahs"
      ? and(
          eq(adPlatformConnections.platform, "meta"),
          eq(adPlatformConnections.ownershipType, "ahs"),
          isNull(adPlatformConnections.customerId)
        )
      : and(
          eq(adPlatformConnections.platform, "meta"),
          eq(adPlatformConnections.ownershipType, "client"),
          eq(adPlatformConnections.customerId, scope.customerId)
        );

  const [connection] = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(connectionWhere)
    .limit(1);

  if (!connection) {
    return { businesses: [], pages: [], adAccounts: [] };
  }

  const rows = await db
    .select({
      id: adPlatformAccounts.id,
      assetType: adPlatformAccounts.assetType,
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
        eq(adPlatformAccounts.platform, "meta"),
        eq(adPlatformAccounts.status, "connected")
      )
    )
    .orderBy(adPlatformAccounts.name);

  const businessMap = new Map<string, string>();
  const pages: ConnectedMetaAssetsSummary["pages"] = [];
  const adAccounts: ConnectedMetaAssetsSummary["adAccounts"] = [];

  for (const row of rows) {
    if (row.externalBusinessId && row.businessName) {
      businessMap.set(row.externalBusinessId, row.businessName);
    }
    const metaFields = parseSafeAssetMetaFields(row.metadata);
    if (row.assetType === "page") {
      pages.push({
        id: row.id,
        externalAccountId: row.externalAccountId,
        name: row.name,
        businessId: row.externalBusinessId,
        businessName: row.businessName,
        webhookSubscriptionStatus: metaFields.webhookSubscriptionStatus,
      });
    } else {
      adAccounts.push({
        id: row.id,
        externalAccountId: row.externalAccountId,
        name: row.name,
        currency: row.currency,
        timezone: row.timezone,
        businessId: row.externalBusinessId,
        businessName: row.businessName,
        accountStatusLabel: metaFields.accountStatusLabel,
      });
    }
  }

  return {
    businesses: Array.from(businessMap.entries()).map(([id, name]) => ({ id, name })),
    pages,
    adAccounts,
  };
}

export interface PersistableMetaAssetInput {
  assetType: "ad_account" | "page";
  externalAccountId: string;
  externalBusinessId: string | null;
  businessName: string | null;
  name: string;
  currency: string;
  timezone: string;
  encryptedAccessToken: string | null;
  metadataJson: string;
}

export interface SyncSelectedMetaAssetsInput {
  connectionId: string;
  expectedRevision: number;
  selectedAssets: PersistableMetaAssetInput[];
}

/**
 * Atomically updates selected Meta assets inside a transaction with optimistic concurrency control.
 * Preserves existing row IDs and clears tokens on deselected assets.
 */
export async function syncSelectedMetaAssetsTransaction(
  input: SyncSelectedMetaAssetsInput
): Promise<{ revision: number; connectedCount: number; disconnectedCount: number }> {
  const expectedDate = new Date(input.expectedRevision);
  const nextRevisionMs = Math.max(Date.now(), input.expectedRevision + 1);
  const now = new Date(nextRevisionMs);

  return await db.transaction(async (tx) => {
    const bumped = await tx
      .update(adPlatformConnections)
      .set({ updatedAt: now })
      .where(
        and(
          eq(adPlatformConnections.id, input.connectionId),
          eq(adPlatformConnections.updatedAt, expectedDate)
        )
      )
      .returning({ id: adPlatformConnections.id });

    if (bumped.length !== 1) {
      throw new AppError(
        "Meta asset selections were modified by another session. Refresh discovery and try again.",
        409,
        "META_ASSETS_CONFLICT"
      );
    }

    const selectedPages = input.selectedAssets
      .filter((a) => a.assetType === "page")
      .map((a) => a.externalAccountId);
    const selectedAdAccounts = input.selectedAssets
      .filter((a) => a.assetType === "ad_account")
      .map((a) => a.externalAccountId);

    for (const asset of input.selectedAssets) {
      await tx
        .insert(adPlatformAccounts)
        .values({
          id: crypto.randomUUID(),
          connectionId: input.connectionId,
          platform: "meta",
          assetType: asset.assetType,
          externalAccountId: asset.externalAccountId,
          externalBusinessId: asset.externalBusinessId,
          businessName: asset.businessName,
          name: asset.name,
          currency: asset.currency,
          timezone: asset.timezone,
          status: "connected",
          accessToken: asset.encryptedAccessToken,
          metadata: asset.metadataJson,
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
            externalBusinessId: asset.externalBusinessId,
            businessName: asset.businessName,
            name: asset.name,
            currency: asset.currency,
            timezone: asset.timezone,
            status: "connected",
            accessToken: asset.encryptedAccessToken,
            metadata: asset.metadataJson,
            updatedAt: now,
          },
        });
    }

    let disconnectedCount = 0;

    // Mark deselected Pages as disconnected, clear Page Access Tokens, and reset webhook subscription state
    const pageDisconnectWhere =
      selectedPages.length > 0
        ? and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "meta"),
            eq(adPlatformAccounts.assetType, "page"),
            eq(adPlatformAccounts.status, "connected"),
            notInArray(adPlatformAccounts.externalAccountId, selectedPages)
          )
        : and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "meta"),
            eq(adPlatformAccounts.assetType, "page"),
            eq(adPlatformAccounts.status, "connected")
          );

    const pagesToDisconnect = await tx
      .select({
        id: adPlatformAccounts.id,
        metadata: adPlatformAccounts.metadata,
      })
      .from(adPlatformAccounts)
      .where(pageDisconnectWhere);

    for (const row of pagesToDisconnect) {
      await tx
        .update(adPlatformAccounts)
        .set({
          status: "disconnected",
          accessToken: null,
          metadata: mergeMetaPageWebhookMetadata(row.metadata, undefined),
          updatedAt: now,
        })
        .where(eq(adPlatformAccounts.id, row.id));
    }
    disconnectedCount += pagesToDisconnect.length;

    // Mark deselected Ad Accounts as disconnected
    const adAccountDisconnectWhere =
      selectedAdAccounts.length > 0
        ? and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "meta"),
            eq(adPlatformAccounts.assetType, "ad_account"),
            inArray(adPlatformAccounts.status, ["connected", "active"]),
            notInArray(adPlatformAccounts.externalAccountId, selectedAdAccounts)
          )
        : and(
            eq(adPlatformAccounts.connectionId, input.connectionId),
            eq(adPlatformAccounts.platform, "meta"),
            eq(adPlatformAccounts.assetType, "ad_account"),
            inArray(adPlatformAccounts.status, ["connected", "active"])
          );

    const disconnectedAdAccounts = await tx
      .update(adPlatformAccounts)
      .set({
        status: "disconnected",
        accessToken: null,
        updatedAt: now,
      })
      .where(adAccountDisconnectWhere)
      .returning({ id: adPlatformAccounts.id });
    disconnectedCount += disconnectedAdAccounts.length;

    return {
      revision: nextRevisionMs,
      connectedCount: input.selectedAssets.length,
      disconnectedCount,
    };
  });
}
