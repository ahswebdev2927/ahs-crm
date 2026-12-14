import crypto from "crypto";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformAccounts, adPlatformConnections } from "@/db/schema";
import {
  googleOwnershipScopeSchema,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";

function assertOwnershipScope(scope: GoogleOwnershipScope): GoogleOwnershipScope {
  return googleOwnershipScopeSchema.parse(scope);
}

function buildConnectionOwnershipWhere(scope: GoogleOwnershipScope): SQL {
  const validScope = assertOwnershipScope(scope);

  if (validScope.ownershipType === "ahs") {
    return and(
      eq(adPlatformConnections.platform, "google"),
      eq(adPlatformConnections.ownershipType, "ahs"),
      isNull(adPlatformConnections.customerId)
    )!;
  }

  return and(
    eq(adPlatformConnections.platform, "google"),
    eq(adPlatformConnections.ownershipType, "client"),
    eq(adPlatformConnections.customerId, validScope.customerId)
  )!;
}

export function mergeJsonMetadata(
  existingMetadata: string | null,
  patch: Record<string, unknown>
): string {
  let base: Record<string, unknown> = {};
  if (existingMetadata) {
    try {
      const parsed = JSON.parse(existingMetadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      base = {};
    }
  }
  return JSON.stringify({ ...base, ...patch });
}

/**
 * Retrieves the Google Ads connection for the specified explicit ownership scope.
 */
export async function findGoogleConnection(ownershipScope: GoogleOwnershipScope) {
  const whereClause = buildConnectionOwnershipWhere(ownershipScope);

  const [connection] = await db
    .select()
    .from(adPlatformConnections)
    .where(whereClause)
    .limit(1);

  return connection ?? null;
}

export interface UpsertGoogleConnectionInput {
  ownershipScope: GoogleOwnershipScope;
  name: string;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: Date | null;
  metadataJson: string;
  connectedById: string;
}

/**
 * Creates or updates the Google connection for the given ownership scope inside a DB transaction.
 * Preserves the existing connection ID and stored refreshToken (when omitted on reconnect).
 */
export async function upsertGoogleConnection(input: UpsertGoogleConnectionInput) {
  const scope = assertOwnershipScope(input.ownershipScope);
  const whereClause = buildConnectionOwnershipWhere(scope);

  return await db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        refreshToken: adPlatformConnections.refreshToken,
      })
      .from(adPlatformConnections)
      .where(whereClause)
      .limit(1);

    const resolvedRefreshToken = input.encryptedRefreshToken ?? existing?.refreshToken ?? null;
    if (!resolvedRefreshToken) {
      throw new Error("Encrypted refresh token is required for Google Ads connection.");
    }

    if (existing) {
      const [updated] = await tx
        .update(adPlatformConnections)
        .set({
          name: input.name,
          status: "connected",
          accessToken: input.encryptedAccessToken,
          refreshToken: resolvedRefreshToken,
          tokenExpiresAt: input.tokenExpiresAt,
          errorMessage: null,
          metadata: input.metadataJson,
          connectedById: input.connectedById,
          updatedAt: now,
        })
        .where(eq(adPlatformConnections.id, existing.id))
        .returning();

      return updated;
    }

    const newId = crypto.randomUUID();
    const insertValues = {
      id: newId,
      platform: "google" as const,
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      name: input.name,
      status: "connected" as const,
      accessToken: input.encryptedAccessToken,
      refreshToken: resolvedRefreshToken,
      tokenExpiresAt: input.tokenExpiresAt,
      errorMessage: null,
      metadata: input.metadataJson,
      connectedById: input.connectedById,
      createdAt: now,
      updatedAt: now,
    };

    const [inserted] =
      scope.ownershipType === "ahs"
        ? await tx
            .insert(adPlatformConnections)
            .values(insertValues)
            .onConflictDoUpdate({
              target: adPlatformConnections.platform,
              targetWhere: sql`${adPlatformConnections.platform} = 'google' AND ${adPlatformConnections.ownershipType} = 'ahs' AND ${adPlatformConnections.customerId} IS NULL`,
              set: {
                name: input.name,
                status: "connected",
                accessToken: input.encryptedAccessToken,
                refreshToken: resolvedRefreshToken,
                tokenExpiresAt: input.tokenExpiresAt,
                errorMessage: null,
                metadata: input.metadataJson,
                connectedById: input.connectedById,
                updatedAt: now,
              },
            })
            .returning()
        : await tx
            .insert(adPlatformConnections)
            .values(insertValues)
            .onConflictDoUpdate({
              target: [adPlatformConnections.customerId, adPlatformConnections.platform],
              targetWhere: sql`${adPlatformConnections.platform} = 'google' AND ${adPlatformConnections.ownershipType} = 'client' AND ${adPlatformConnections.customerId} IS NOT NULL`,
              set: {
                name: input.name,
                status: "connected",
                accessToken: input.encryptedAccessToken,
                refreshToken: resolvedRefreshToken,
                tokenExpiresAt: input.tokenExpiresAt,
                errorMessage: null,
                metadata: input.metadataJson,
                connectedById: input.connectedById,
                updatedAt: now,
              },
            })
            .returning();

    return inserted;
  });
}

export interface UpdateGoogleRefreshedTokensInput {
  connectionId: string;
  ownershipScope: GoogleOwnershipScope;
  encryptedAccessToken: string;
  encryptedRefreshToken?: string | null;
  tokenExpiresAt: Date;
  metadataPatch?: Record<string, unknown>;
}

/**
 * Persists a refreshed Google OAuth access token (and optional rotated refresh token).
 */
export async function updateGoogleRefreshedTokens(input: UpdateGoogleRefreshedTokensInput) {
  const whereClause = buildConnectionOwnershipWhere(input.ownershipScope);

  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        refreshToken: adPlatformConnections.refreshToken,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .limit(1);

    if (!existing) return null;

    const mergedMetadata = input.metadataPatch
      ? mergeJsonMetadata(existing.metadata, input.metadataPatch)
      : existing.metadata;

    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: "connected",
        accessToken: input.encryptedAccessToken,
        refreshToken: input.encryptedRefreshToken ?? existing.refreshToken,
        tokenExpiresAt: input.tokenExpiresAt,
        errorMessage: null,
        metadata: mergedMetadata,
        updatedAt: new Date(),
      })
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .returning();

    return updated ?? null;
  });
}

/**
 * Disconnects the scoped Google connection and clears stored credentials inside a DB transaction.
 */
export async function disconnectGoogleConnection(ownershipScope: GoogleOwnershipScope) {
  const whereClause = buildConnectionOwnershipWhere(ownershipScope);

  return await db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(whereClause)
      .limit(1);

    if (!existing) return null;

    const updatedMetadata = existing.metadata
      ? mergeJsonMetadata(existing.metadata, {
          hasRefreshToken: false,
          mccVerifiedAt: null,
          mccVerificationError: null,
        })
      : null;

    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: "disconnected",
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
        errorMessage: null,
        metadata: updatedMetadata,
        updatedAt: now,
      })
      .where(eq(adPlatformConnections.id, existing.id))
      .returning();

    if (updated) {
      await tx
        .update(adPlatformAccounts)
        .set({
          status: "disconnected",
          accessToken: null,
          updatedAt: now,
        })
        .where(eq(adPlatformAccounts.connectionId, updated.id));
    }

    return updated ?? null;
  });
}

/**
 * Updates Google connection health status within an explicit ownership scope.
 */
export async function markGoogleConnectionStatus(input: {
  connectionId: string;
  ownershipScope: GoogleOwnershipScope;
  status: "connected" | "disconnected" | "expired" | "error";
  errorMessage: string | null;
  metadataPatch?: Record<string, unknown>;
}) {
  const whereClause = buildConnectionOwnershipWhere(input.ownershipScope);

  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .limit(1);

    if (!existing) return null;

    const mergedMetadata = input.metadataPatch
      ? mergeJsonMetadata(existing.metadata, input.metadataPatch)
      : existing.metadata;

    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: input.status,
        errorMessage: input.errorMessage,
        metadata: mergedMetadata,
        updatedAt: new Date(),
      })
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .returning();

    return updated ?? null;
  });
}

/**
 * Patches JSON metadata on the scoped Google connection without changing status.
 */
export async function updateGoogleConnectionMetadataPatch(input: {
  connectionId: string;
  ownershipScope: GoogleOwnershipScope;
  metadataPatch: Record<string, unknown>;
}) {
  const whereClause = buildConnectionOwnershipWhere(input.ownershipScope);

  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .limit(1);

    if (!existing) return null;

    const mergedMetadata = mergeJsonMetadata(existing.metadata, input.metadataPatch);
    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        metadata: mergedMetadata,
        updatedAt: new Date(),
      })
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .returning();

    return updated ?? null;
  });
}
