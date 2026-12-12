import crypto from "crypto";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { adPlatformAccounts, adPlatformConnections } from "@/db/schema";
import {
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import {
  consumeOAuthStateAtomically as consumeProviderOAuthStateAtomically,
  createOAuthStateRecord,
  purgeExpiredOAuthStates,
  type CreateOAuthStateInput,
} from "./oauth-state.repository";

export { createOAuthStateRecord, purgeExpiredOAuthStates, type CreateOAuthStateInput };

function assertOwnershipScope(scope: MetaOwnershipScope): MetaOwnershipScope {
  return metaOwnershipScopeSchema.parse(scope);
}

function buildConnectionOwnershipWhere(scope: MetaOwnershipScope): SQL {
  const validScope = assertOwnershipScope(scope);

  if (validScope.ownershipType === "ahs") {
    return and(
      eq(adPlatformConnections.platform, "meta"),
      eq(adPlatformConnections.ownershipType, "ahs"),
      isNull(adPlatformConnections.customerId)
    )!;
  }

  return and(
    eq(adPlatformConnections.platform, "meta"),
    eq(adPlatformConnections.ownershipType, "client"),
    eq(adPlatformConnections.customerId, validScope.customerId)
  )!;
}

export interface ConsumeOAuthStateInput {
  nonceHash: string;
  userId: string;
  ownershipScope: MetaOwnershipScope;
  now: number;
}

/**
 * Atomically consumes an unconsumed, unexpired Meta OAuth state nonce.
 * Returns true if exactly one matching row was updated.
 */
export async function consumeOAuthStateAtomically(
  input: ConsumeOAuthStateInput
): Promise<boolean> {
  return consumeProviderOAuthStateAtomically({
    provider: "meta",
    nonceHash: input.nonceHash,
    userId: input.userId,
    ownershipScope: input.ownershipScope,
    now: input.now,
  });
}

/**
 * Retrieves the Meta connection for the specified explicit ownership scope.
 */
export async function findMetaConnection(ownershipScope: MetaOwnershipScope) {
  const whereClause = buildConnectionOwnershipWhere(ownershipScope);

  const [connection] = await db
    .select()
    .from(adPlatformConnections)
    .where(whereClause)
    .limit(1);

  return connection ?? null;
}

export interface UpsertMetaConnectionInput {
  ownershipScope: MetaOwnershipScope;
  name: string;
  encryptedAccessToken: string;
  tokenExpiresAt: Date | null;
  metadataJson: string;
  connectedById: string;
}

/**
 * Creates or updates the Meta connection for the given ownership scope inside a DB transaction.
 * Preserves the existing connection ID on reconnect so linked assets remain intact.
 */
export async function upsertMetaConnection(input: UpsertMetaConnectionInput) {
  const scope = assertOwnershipScope(input.ownershipScope);
  const whereClause = buildConnectionOwnershipWhere(scope);

  return await db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select({ id: adPlatformConnections.id })
      .from(adPlatformConnections)
      .where(whereClause)
      .limit(1);

    if (existing) {
      const [updated] = await tx
        .update(adPlatformConnections)
        .set({
          name: input.name,
          status: "connected",
          accessToken: input.encryptedAccessToken,
          refreshToken: null,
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
      platform: "meta" as const,
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      name: input.name,
      status: "connected" as const,
      accessToken: input.encryptedAccessToken,
      refreshToken: null,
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
              targetWhere: sql`${adPlatformConnections.platform} = 'meta' AND ${adPlatformConnections.ownershipType} = 'ahs' AND ${adPlatformConnections.customerId} IS NULL`,
              set: {
                name: input.name,
                status: "connected",
                accessToken: input.encryptedAccessToken,
                refreshToken: null,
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
              targetWhere: sql`${adPlatformConnections.platform} = 'meta' AND ${adPlatformConnections.ownershipType} = 'client' AND ${adPlatformConnections.customerId} IS NOT NULL`,
              set: {
                name: input.name,
                status: "connected",
                accessToken: input.encryptedAccessToken,
                refreshToken: null,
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

/**
 * Disconnects the scoped Meta connection and clears stored credentials
 * (including linked Page Access Tokens) inside a single transaction.
 */
export async function disconnectMetaConnection(ownershipScope: MetaOwnershipScope) {
  const whereClause = buildConnectionOwnershipWhere(ownershipScope);

  return await db.transaction(async (tx) => {
    const now = new Date();
    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: "disconnected",
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
        errorMessage: null,
        updatedAt: now,
      })
      .where(whereClause)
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
 * Updates connection health status (e.g., expired or error) within an explicit ownership scope.
 */
export async function markMetaConnectionStatus(input: {
  connectionId: string;
  ownershipScope: MetaOwnershipScope;
  status: "connected" | "disconnected" | "expired" | "error";
  errorMessage: string | null;
}) {
  const whereClause = buildConnectionOwnershipWhere(input.ownershipScope);

  return await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: input.status,
        errorMessage: input.errorMessage,
        updatedAt: new Date(),
      })
      .where(and(eq(adPlatformConnections.id, input.connectionId), whereClause))
      .returning();

    return updated ?? null;
  });
}

/**
 * Updates connection health status and merges diagnostic metadata by connectionId.
 */
export async function markMetaConnectionHealthById(input: {
  connectionId: string;
  status: "connected" | "disconnected" | "expired" | "error";
  errorMessage: string | null;
  metadataPatch?: Record<string, unknown>;
}) {
  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: adPlatformConnections.id,
        metadata: adPlatformConnections.metadata,
      })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, input.connectionId))
      .limit(1);

    if (!existing) return null;

    let mergedMetadata = existing.metadata;
    if (input.metadataPatch) {
      let base: Record<string, unknown> = {};
      if (existing.metadata) {
        try {
          const parsed = JSON.parse(existing.metadata);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            base = parsed as Record<string, unknown>;
          }
        } catch {
          base = {};
        }
      }
      mergedMetadata = JSON.stringify({ ...base, ...input.metadataPatch });
    }

    const [updated] = await tx
      .update(adPlatformConnections)
      .set({
        status: input.status,
        errorMessage: input.errorMessage,
        metadata: mergedMetadata,
        updatedAt: new Date(),
      })
      .where(eq(adPlatformConnections.id, input.connectionId))
      .returning();

    return updated ?? null;
  });
}
