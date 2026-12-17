import { and, eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { oauthStates } from "@/db/schema";
import {
  oauthProviderSchema,
  platformOwnershipScopeSchema,
  type OAuthProvider,
  type PlatformOwnershipScope,
} from "../schemas/oauth-scope.schema";

const CONSUMED_OAUTH_STATE_RETENTION_MS = 24 * 60 * 60 * 1000;

function assertOwnershipScope(scope: PlatformOwnershipScope): PlatformOwnershipScope {
  return platformOwnershipScopeSchema.parse(scope);
}

function buildOAuthStateCustomerWhere(scope: PlatformOwnershipScope): SQL {
  const validScope = assertOwnershipScope(scope);

  if (validScope.ownershipType === "ahs") {
    return isNull(oauthStates.customerId);
  }

  return eq(oauthStates.customerId, validScope.customerId);
}

export interface CreateOAuthStateInput {
  id: string;
  provider: OAuthProvider;
  nonceHash: string;
  userId: string;
  ownershipScope: PlatformOwnershipScope;
  expiresAt: number;
  createdAt: number;
}

/**
 * Persists a short-lived hashed OAuth state nonce bound to provider, user, and ownership scope.
 */
export async function createOAuthStateRecord(input: CreateOAuthStateInput) {
  const provider = oauthProviderSchema.parse(input.provider);
  const scope = assertOwnershipScope(input.ownershipScope);

  const [created] = await db
    .insert(oauthStates)
    .values({
      id: input.id,
      provider,
      nonceHash: input.nonceHash,
      userId: input.userId,
      customerId: scope.customerId,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: input.createdAt,
    })
    .returning();

  return created;
}

/**
 * Opportunistically purges expired or old consumed OAuth state nonces.
 */
export async function purgeExpiredOAuthStates(now: number): Promise<void> {
  const consumedCutoff = now - CONSUMED_OAUTH_STATE_RETENTION_MS;
  await db
    .delete(oauthStates)
    .where(
      or(
        lt(oauthStates.expiresAt, now),
        and(isNotNull(oauthStates.consumedAt), lt(oauthStates.createdAt, consumedCutoff))
      )
    );
}

export interface ConsumeOAuthStateInput {
  provider: OAuthProvider;
  nonceHash: string;
  userId: string;
  ownershipScope: PlatformOwnershipScope;
  now: number;
}

/**
 * Atomically consumes an unconsumed, unexpired OAuth state nonce for the given provider.
 * Returns true if exactly one matching row was updated.
 */
export async function consumeOAuthStateAtomically(
  input: ConsumeOAuthStateInput
): Promise<boolean> {
  const provider = oauthProviderSchema.parse(input.provider);
  const scope = assertOwnershipScope(input.ownershipScope);

  const updated = await db
    .update(oauthStates)
    .set({ consumedAt: input.now })
    .where(
      and(
        eq(oauthStates.nonceHash, input.nonceHash),
        eq(oauthStates.provider, provider),
        eq(oauthStates.userId, input.userId),
        buildOAuthStateCustomerWhere(scope),
        isNull(oauthStates.consumedAt),
        sql`${oauthStates.expiresAt} > ${input.now}`
      )
    )
    .returning({ id: oauthStates.id });

  return updated.length === 1;
}

export interface ConsumedOAuthStateRecord {
  id: string;
  userId: string;
  customerId: string | null;
}

/**
 * Atomically consumes an unconsumed, unexpired OAuth state nonce for the given provider
 * and returns the bound userId and customerId so callbacks can recover the initiating user.
 */
export async function consumeOAuthStateRecordAtomically(
  input: ConsumeOAuthStateInput
): Promise<ConsumedOAuthStateRecord | null> {
  const provider = oauthProviderSchema.parse(input.provider);
  const scope = assertOwnershipScope(input.ownershipScope);

  const [updated] = await db
    .update(oauthStates)
    .set({ consumedAt: input.now })
    .where(
      and(
        eq(oauthStates.nonceHash, input.nonceHash),
        eq(oauthStates.provider, provider),
        eq(oauthStates.userId, input.userId),
        buildOAuthStateCustomerWhere(scope),
        isNull(oauthStates.consumedAt),
        sql`${oauthStates.expiresAt} > ${input.now}`
      )
    )
    .returning({
      id: oauthStates.id,
      userId: oauthStates.userId,
      customerId: oauthStates.customerId,
    });

  return updated ?? null;
}
