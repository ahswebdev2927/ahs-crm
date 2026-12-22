import crypto from "crypto";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecret, encryptSecret } from "../utils/encryption";
import {
  META_CONFIGURED_SCOPES,
  META_GRAPH_API_BASE_URL,
  META_OAUTH_CALLBACK_PATH,
  META_OAUTH_DIALOG_BASE_URL,
  META_OAUTH_STATE_TTL_SECONDS,
} from "../constants/meta.constants";
import {
  buildAppSecretProof,
  fetchMetaGraphJson,
} from "../providers/meta/meta-graph.client";
import {
  getMetaMockServerCredentials,
  isMetaMockModeEnabled,
} from "./__mocks__/meta-mock-config";

export { buildAppSecretProof };
import {
  metaConnectionMetadataSchema,
  metaDebugTokenResponseSchema,
  metaEnvSchema,
  metaOAuthCallbackQuerySchema,
  metaOAuthStatePayloadSchema,
  metaOwnershipScopeSchema,
  metaTokenExchangeResponseSchema,
  metaUserProfileSchema,
  type MetaEnvConfig,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import {
  consumeOAuthStateAtomically,
  createOAuthStateRecord,
  disconnectMetaConnection,
  findMetaConnection,
  markMetaConnectionStatus,
  purgeExpiredOAuthStates,
  upsertMetaConnection,
} from "../repositories/meta-connection.repository";

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates and returns server-side Meta OAuth environment configuration.
 * Fails fast if required credentials or ENCRYPTION_KEY are missing or invalid.
 */
export function getMetaOAuthConfig(): MetaEnvConfig {
  const mockMode = isMetaMockModeEnabled();
  const mockCreds = mockMode ? getMetaMockServerCredentials() : null;

  const parsed = metaEnvSchema.safeParse({
    APP_ENV: process.env.APP_ENV === "production" ? "production" : "development",
    META_APP_ID: process.env.META_APP_ID ?? mockCreds?.appId,
    META_APP_SECRET: process.env.META_APP_SECRET ?? mockCreds?.appSecret,
    META_GRAPH_API_VERSION:
      process.env.META_GRAPH_API_VERSION ?? mockCreds?.graphApiVersion,
    META_REDIRECT_URI:
      process.env.META_REDIRECT_URI ??
      (mockMode ? "http://localhost:3000/api/integrations/meta/callback" : undefined),
    META_LOGIN_FOR_BUSINESS_CONFIG_ID:
      process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID ??
      (mockMode ? "mock_ahs_login_config_id" : undefined),
    META_WEBHOOK_VERIFY_TOKEN:
      process.env.META_WEBHOOK_VERIFY_TOKEN ?? mockCreds?.verifyToken,
    ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
  });

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    logger.error(
      {
        event: "META_OAUTH_CONFIG_INVALID",
        field: firstIssue?.path.join("."),
      },
      "Meta OAuth environment configuration is invalid or incomplete"
    );
    throw new AppError(
      "Meta integration is not properly configured on the server.",
      500,
      "META_CONFIG_ERROR"
    );
  }

  return parsed.data;
}

/**
 * Generates an OAuth authorization URL (Login for Business config_id) and encrypted state cookie.
 */
export async function createMetaAuthSession(
  userId: string,
  ownershipScope: MetaOwnershipScope
): Promise<{ authUrl: string; encryptedStateCookie: string }> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const config = getMetaOAuthConfig();

  if (scope.ownershipType === "client") {
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, scope.customerId))
      .limit(1);

    if (!customer) {
      throw new AppError("Target customer not found.", 404, "CUSTOMER_NOT_FOUND");
    }
  }

  const now = Date.now();
  await purgeExpiredOAuthStates(now);

  const nonce = crypto.randomBytes(32).toString("hex");
  const nonceHash = sha256Hex(nonce);
  const expiresAt = now + META_OAUTH_STATE_TTL_SECONDS * 1000;

  await createOAuthStateRecord({
    id: crypto.randomUUID(),
    provider: "meta",
    nonceHash,
    userId,
    ownershipScope: scope,
    expiresAt,
    createdAt: now,
  });

  const cookiePayload = JSON.stringify({
    state: nonce,
    userId,
    ownershipType: scope.ownershipType,
    customerId: scope.customerId,
    expiresAt,
  });
  const encryptedStateCookie = encryptSecret(cookiePayload);

  let authUrl: string;
  if (isMetaMockModeEnabled()) {
    const callbackUrl = new URL(`http://localhost:3000${META_OAUTH_CALLBACK_PATH}`);
    callbackUrl.searchParams.set("code", "mock_auth_code_ahs");
    callbackUrl.searchParams.set("state", nonce);
    authUrl = callbackUrl.toString();
  } else {
    const authParams = new URLSearchParams({
      client_id: config.META_APP_ID,
      redirect_uri: config.META_REDIRECT_URI,
      state: nonce,
      response_type: "code",
      config_id: config.META_LOGIN_FOR_BUSINESS_CONFIG_ID,
      override_default_response_type: "true",
    });

    authUrl = `${META_OAUTH_DIALOG_BASE_URL}/${config.META_GRAPH_API_VERSION}/dialog/oauth?${authParams.toString()}`;
  }

  return { authUrl, encryptedStateCookie };
}

/**
 * Validates the encrypted state cookie and atomically consumes the server-side nonce.
 */
export async function validateAndConsumeMetaOAuthState(input: {
  encryptedCookie: string | undefined;
  queryState: string | undefined;
  currentUserId: string;
  expectedScope: MetaOwnershipScope;
}): Promise<void> {
  const scope = metaOwnershipScopeSchema.parse(input.expectedScope);

  if (!input.encryptedCookie || !input.queryState) {
    throw new AppError("Missing OAuth state parameter or session cookie.", 400, "META_STATE_MISSING");
  }

  let decryptedJson: string;
  try {
    decryptedJson = decryptSecret(input.encryptedCookie);
  } catch {
    throw new AppError("Invalid OAuth state cookie.", 400, "META_STATE_INVALID");
  }

  let parsedPayload: z.infer<typeof metaOAuthStatePayloadSchema>;
  try {
    parsedPayload = metaOAuthStatePayloadSchema.parse(JSON.parse(decryptedJson));
  } catch {
    throw new AppError("Malformed OAuth state payload.", 400, "META_STATE_INVALID");
  }

  const now = Date.now();
  if (parsedPayload.expiresAt <= now) {
    throw new AppError("OAuth session expired. Please try connecting again.", 400, "META_STATE_EXPIRED");
  }

  if (parsedPayload.userId !== input.currentUserId) {
    logger.warn(
      { event: "META_OAUTH_USER_MISMATCH", currentUserId: input.currentUserId },
      "Meta OAuth callback rejected due to user mismatch"
    );
    throw new AppError("OAuth session does not match the current user.", 403, "META_STATE_USER_MISMATCH");
  }

  if (
    parsedPayload.ownershipType !== scope.ownershipType ||
    parsedPayload.customerId !== scope.customerId
  ) {
    throw new AppError("OAuth session does not match the target ownership scope.", 403, "META_STATE_SCOPE_MISMATCH");
  }

  if (!timingSafeStringEqual(parsedPayload.state, input.queryState)) {
    throw new AppError("OAuth state mismatch. Please restart the connection.", 400, "META_STATE_MISMATCH");
  }

  const nonceHash = sha256Hex(input.queryState);
  const consumed = await consumeOAuthStateAtomically({
    nonceHash,
    userId: input.currentUserId,
    ownershipScope: scope,
    now,
  });

  if (!consumed) {
    throw new AppError(
      "OAuth state has already been used or expired. Please restart the connection.",
      400,
      "META_STATE_REPLAY"
    );
  }
}

/**
 * Two-step Meta OAuth token exchange:
 * 1) Authorization code -> short-lived User Access Token (never retried blindly)
 * 2) Short-lived token -> long-lived User Access Token (~60 days)
 */
export async function exchangeCodeForLongLivedToken(code: string, config: MetaEnvConfig) {
  const shortLivedParams = new URLSearchParams({
    client_id: config.META_APP_ID,
    client_secret: config.META_APP_SECRET,
    redirect_uri: config.META_REDIRECT_URI,
    code,
  });

  const shortLivedUrl = `${META_GRAPH_API_BASE_URL}/${config.META_GRAPH_API_VERSION}/oauth/access_token?${shortLivedParams.toString()}`;
  const shortLived = await fetchMetaGraphJson(shortLivedUrl, metaTokenExchangeResponseSchema, {
    allowRetry: false,
    operation: "code_exchange",
  });

  const longLivedParams = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: config.META_APP_ID,
    client_secret: config.META_APP_SECRET,
    fb_exchange_token: shortLived.access_token,
  });

  const longLivedUrl = `${META_GRAPH_API_BASE_URL}/${config.META_GRAPH_API_VERSION}/oauth/access_token?${longLivedParams.toString()}`;
  return await fetchMetaGraphJson(longLivedUrl, metaTokenExchangeResponseSchema, {
    allowRetry: false,
    operation: "long_lived_token_exchange",
  });
}

/**
 * Validates token authenticity, App ID match, granted scopes, and authorizing Meta user profile.
 */
export async function inspectMetaToken(accessToken: string, config: MetaEnvConfig) {
  const appAccessToken = `${config.META_APP_ID}|${config.META_APP_SECRET}`;
  const debugParams = new URLSearchParams({
    input_token: accessToken,
    access_token: appAccessToken,
    appsecret_proof: buildAppSecretProof(appAccessToken, config.META_APP_SECRET),
  });

  const debugUrl = `${META_GRAPH_API_BASE_URL}/${config.META_GRAPH_API_VERSION}/debug_token?${debugParams.toString()}`;
  const debugRes = await fetchMetaGraphJson(debugUrl, metaDebugTokenResponseSchema, {
    allowRetry: true,
    operation: "debug_token",
  });

  if (!debugRes.data.is_valid || debugRes.data.app_id !== config.META_APP_ID) {
    throw new AppError("Meta token validation failed or App ID mismatch.", 400, "META_TOKEN_INVALID");
  }

  const grantedSet = new Set(debugRes.data.scopes);
  const missingScopes = META_CONFIGURED_SCOPES.filter((s) => !grantedSet.has(s));
  if (missingScopes.length > 0) {
    throw new AppError(
      `Missing required Meta permissions: ${missingScopes.join(", ")}.`,
      400,
      "META_PERMISSIONS_MISSING"
    );
  }

  const profileParams = new URLSearchParams({
    fields: "id,name",
    access_token: accessToken,
    appsecret_proof: buildAppSecretProof(accessToken, config.META_APP_SECRET),
  });
  const profileUrl = `${META_GRAPH_API_BASE_URL}/${config.META_GRAPH_API_VERSION}/me?${profileParams.toString()}`;
  const profile = await fetchMetaGraphJson(profileUrl, metaUserProfileSchema, {
    allowRetry: true,
    operation: "user_profile",
  });

  return { debugData: debugRes.data, profile };
}

/**
 * Handles the complete Meta OAuth callback:
 * 1) Checks Meta OAuth error params
 * 2) Validates encrypted state cookie & atomically consumes nonce
 * 3) Exchanges code -> short-lived -> long-lived token
 * 4) Validates token, App ID, and configured scopes
 * 5) Encrypts token & upserts scoped connection in a transaction
 */
export async function completeMetaOAuthCallback(input: {
  rawQuery: Record<string, string | undefined>;
  encryptedStateCookie: string | undefined;
  currentUserId: string;
  ownershipScope: MetaOwnershipScope;
}) {
  const scope = metaOwnershipScopeSchema.parse(input.ownershipScope);
  const query = metaOAuthCallbackQuerySchema.parse(input.rawQuery);

  if (query.error) {
    logger.warn(
      { event: "META_OAUTH_DENIED", error: query.error, reason: query.error_reason },
      "User denied or cancelled Meta OAuth authorization"
    );
    throw new AppError("Meta authorization was cancelled or denied.", 400, "META_OAUTH_DENIED");
  }

  await validateAndConsumeMetaOAuthState({
    encryptedCookie: input.encryptedStateCookie,
    queryState: query.state,
    currentUserId: input.currentUserId,
    expectedScope: scope,
  });

  if (!query.code) {
    throw new AppError("Authorization code is missing from Meta callback.", 400, "META_CODE_MISSING");
  }

  const config = getMetaOAuthConfig();
  const longLived = await exchangeCodeForLongLivedToken(query.code, config);
  const { debugData, profile } = await inspectMetaToken(longLived.access_token, config);

  const encryptedAccessToken = encryptSecret(longLived.access_token);
  if (!encryptedAccessToken) {
    throw new AppError("Failed to encrypt Meta credentials.", 500, "META_ENCRYPTION_FAILED");
  }

  const tokenExpiresAt =
    debugData.expires_at && debugData.expires_at > 0
      ? new Date(debugData.expires_at * 1000)
      : longLived.expires_in && longLived.expires_in > 0
        ? new Date(Date.now() + longLived.expires_in * 1000)
        : null;

  const metadata = metaConnectionMetadataSchema.parse({
    ownershipType: scope.ownershipType,
    metaUserId: profile.id,
    metaUserName: profile.name,
    grantedScopes: debugData.scopes,
    dataAccessExpiresAt:
      debugData.data_access_expires_at && debugData.data_access_expires_at > 0
        ? debugData.data_access_expires_at * 1000
        : null,
    tokenType: "long_lived_user",
    isMock: isMetaMockModeEnabled() || undefined,
  });

  const saved = await upsertMetaConnection({
    ownershipScope: scope,
    name: `Meta (${profile.name})`,
    encryptedAccessToken,
    tokenExpiresAt,
    metadataJson: JSON.stringify(metadata),
    connectedById: input.currentUserId,
  });

  await recordAuditLog({
    userId: input.currentUserId,
    action: "advertising:meta_connected",
    entityType: "ad_platform_connections",
    entityId: saved.id,
    newData: {
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      metaUserId: profile.id,
      grantedScopes: debugData.scopes,
    },
  });

  return saved;
}

/**
 * Disconnects the scoped Meta connection, clears credentials, and logs audit history.
 */
export async function disconnectMetaIntegration(
  currentUserId: string,
  ownershipScope: MetaOwnershipScope
) {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const disconnected = await disconnectMetaConnection(scope);

  if (disconnected) {
    await recordAuditLog({
      userId: currentUserId,
      action: "advertising:meta_disconnected",
      entityType: "ad_platform_connections",
      entityId: disconnected.id,
      newData: {
        ownershipType: scope.ownershipType,
        customerId: scope.customerId,
        status: "disconnected",
      },
    });
  }

  return disconnected;
}

/**
 * Validates stored Meta connection health (expiry / data-access expiry / debug_token check).
 */
export async function validateStoredMetaConnection(ownershipScope: MetaOwnershipScope) {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findMetaConnection(scope);
  if (!connection || connection.status === "disconnected" || !connection.accessToken) {
    return connection;
  }

  const now = Date.now();
  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= now) {
    return await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Meta access token has expired. Please reconnect.",
    });
  }

  const config = getMetaOAuthConfig();
  let plainToken: string;
  try {
    plainToken = decryptSecret(connection.accessToken);
  } catch {
    return await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "error",
      errorMessage: "Stored Meta credentials could not be decrypted. Please reconnect.",
    });
  }

  try {
    await inspectMetaToken(plainToken, config);
    return connection;
  } catch (error) {
    const message =
      error instanceof AppError ? error.message : "Meta token validation failed. Please reconnect.";
    return await markMetaConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: message,
    });
  }
}
