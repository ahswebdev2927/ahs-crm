import crypto from "crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { customers, users } from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecretWithKey, encryptSecretWithKey } from "../utils/encryption";
import {
  GOOGLE_ADS_REQUIRED_SCOPE,
  GOOGLE_OAUTH_AUTH_URL,
  GOOGLE_OAUTH_SCOPES,
  GOOGLE_OAUTH_STATE_TTL_SECONDS,
  GOOGLE_TOKEN_REFRESH_BUFFER_MS,
} from "../constants/google.constants";
import {
  exchangeGoogleAuthCode,
  fetchGoogleTokenInfo,
  GoogleOAuthError,
  refreshGoogleAccessToken,
  revokeGoogleToken,
  type FetchLike,
} from "../providers/google/google-oauth.client";
import {
  GoogleAdsApiError,
  type GoogleAdsClientAuthContext,
} from "../providers/google/google-ads.client";
import {
  googleConnectionMetadataSchema,
  googleEnvSchema,
  googleOAuthCallbackQuerySchema,
  googleOAuthStatePayloadSchema,
  googleOwnershipScopeSchema,
  type GoogleConnectionMetadata,
  type GoogleEnvConfig,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";
import {
  consumeOAuthStateRecordAtomically,
  createOAuthStateRecord,
  purgeExpiredOAuthStates,
} from "../repositories/oauth-state.repository";
import {
  disconnectGoogleConnection,
  findGoogleConnection,
  markGoogleConnectionStatus,
  updateGoogleRefreshedTokens,
  upsertGoogleConnection,
} from "../repositories/google-connection.repository";
import {
  getGoogleRecoveryHealthMetrics,
  type GoogleRecoveryHealthMetrics,
} from "../repositories/google-recovery.repository";
import type {
  GoogleErrorCategory,
  GoogleErrorOrigin,
} from "../utils/google-error-classifier";
import {
  getGoogleMockServerCredentials,
  isGoogleMockModeEnabled,
} from "./__mocks__/google-mock-config";

export interface GoogleOAuthDeps {
  fetchFn?: FetchLike;
  nowFn?: () => number;
}

export type GoogleHealthState =
  | "healthy"
  | "expiring_soon"
  | "rate_limited"
  | "expired"
  | "error"
  | "disconnected";

export interface GoogleConnectionHealthSnapshot {
  connectionId: string | null;
  status: "connected" | "disconnected" | "expired" | "error" | "missing";
  healthState: GoogleHealthState;
  mccCustomerId: string | null;
  mccDescriptiveName: string | null;
  mccVerifiedAt: number | null;
  mccVerificationError: string | null;
  googleUserEmail: string | null;
  grantedScopes: string[];
  hasRefreshToken: boolean;
  tokenExpiresAt: Date | null;
  expiresInSeconds: number | null;
  lastTokenRefreshAt: number | null;
  lastHealthCheckAt: number | null;
  errorMessage: string | null;
  updatedAt: Date | null;
  errorOrigin: GoogleErrorOrigin | null;
  errorCategory: GoogleErrorCategory | null;
  requiresReauthorization: boolean;
  rateLimitResetAt: Date | null;
  accounts: GoogleRecoveryHealthMetrics["accounts"];
  webhook: GoogleRecoveryHealthMetrics["webhook"];
  sync: GoogleRecoveryHealthMetrics["sync"];
  leads: GoogleRecoveryHealthMetrics["leads"];
  jobs: GoogleRecoveryHealthMetrics["jobs"];
  recentLogs: GoogleRecoveryHealthMetrics["recentLogs"];
  activity: GoogleRecoveryHealthMetrics["activity"];
}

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
 * Formats a 10-digit Google Ads Customer / MCC ID into XXX-XXX-XXXX for display.
 */
export function formatMccCustomerId(customerId: string): string {
  const digits = customerId.replace(/\D/g, "");
  if (digits.length !== 10) return customerId;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function extractClaimsFromIdToken(idToken: string | undefined): {
  email: string | null;
  sub: string | null;
} {
  if (!idToken) return { email: null, sub: null };
  const parts = idToken.split(".");
  if (parts.length !== 3) return { email: null, sub: null };

  try {
    const decoded = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    const emailRes = z.string().trim().email().safeParse(parsed.email);
    const subRes = z.string().trim().min(1).safeParse(parsed.sub);
    return {
      email: emailRes.success ? emailRes.data : null,
      sub: subRes.success ? subRes.data : null,
    };
  } catch {
    return { email: null, sub: null };
  }
}

function parseGoogleMetadata(raw: string | null): GoogleConnectionMetadata | null {
  if (!raw) return null;
  try {
    const parsed = googleConnectionMetadataSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Validates and returns server-side Google OAuth environment configuration.
 * Fails fast if required credentials or GOOGLE_TOKEN_ENCRYPTION_KEY are missing or invalid.
 */
export function getGoogleOAuthConfig(): GoogleEnvConfig {
  const mockMode = isGoogleMockModeEnabled();
  const mockCreds = mockMode ? getGoogleMockServerCredentials() : null;

  const parsed = googleEnvSchema.safeParse({
    APP_ENV: process.env.APP_ENV === "production" ? "production" : "development",
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? mockCreds?.clientId,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET ?? mockCreds?.clientSecret,
    GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI ?? mockCreds?.redirectUri,
    GOOGLE_ADS_MCC_CUSTOMER_ID:
      process.env.GOOGLE_ADS_MCC_CUSTOMER_ID ?? mockCreds?.mccCustomerId,
    GOOGLE_ADS_DEVELOPER_TOKEN: process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
    GOOGLE_ADS_API_VERSION:
      process.env.GOOGLE_ADS_API_VERSION ?? mockCreds?.apiVersion,
    GOOGLE_TOKEN_ENCRYPTION_KEY:
      process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ??
      (mockMode ? "mock_google_token_encryption_key_32chars_min" : undefined),
  });

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    logger.error(
      {
        event: "GOOGLE_OAUTH_CONFIG_INVALID",
        field: firstIssue?.path.join("."),
      },
      "Google OAuth environment configuration is invalid or incomplete"
    );
    throw new AppError(
      "Google Ads integration is not properly configured on the server.",
      500,
      "GOOGLE_CONFIG_ERROR"
    );
  }

  return parsed.data;
}

/**
 * Generates a Google OAuth 2.0 authorization URL (offline access + consent prompt) and encrypted state cookie.
 */
export async function createGoogleAuthSession(
  userId: string,
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<{ authUrl: string; encryptedStateCookie: string }> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const config = getGoogleOAuthConfig();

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

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  await purgeExpiredOAuthStates(now);

  const nonce = crypto.randomBytes(32).toString("hex");
  const nonceHash = sha256Hex(nonce);
  const expiresAt = now + GOOGLE_OAUTH_STATE_TTL_SECONDS * 1000;

  await createOAuthStateRecord({
    id: crypto.randomUUID(),
    provider: "google",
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
  const encryptedStateCookie = encryptSecretWithKey(
    cookiePayload,
    config.GOOGLE_TOKEN_ENCRYPTION_KEY
  );

  if (isGoogleMockModeEnabled()) {
    const callbackUrl = new URL(config.GOOGLE_REDIRECT_URI);
    callbackUrl.searchParams.set("code", "mock_google_auth_code_ahs");
    callbackUrl.searchParams.set("state", nonce);
    return { authUrl: callbackUrl.toString(), encryptedStateCookie };
  }

  const authParams = new URLSearchParams({
    client_id: config.GOOGLE_CLIENT_ID,
    redirect_uri: config.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: GOOGLE_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: nonce,
  });

  const authUrl = `${GOOGLE_OAUTH_AUTH_URL}?${authParams.toString()}`;
  return { authUrl, encryptedStateCookie };
}

/**
 * Validates the encrypted state cookie and atomically consumes the server-side nonce.
 */
export async function validateAndConsumeGoogleOAuthState(
  input: {
    encryptedCookie: string | undefined;
    queryState: string | undefined;
    currentUserId?: string;
    expectedScope: GoogleOwnershipScope;
  },
  deps?: GoogleOAuthDeps
): Promise<{ userId: string }> {
  const scope = googleOwnershipScopeSchema.parse(input.expectedScope);

  if (!input.encryptedCookie || !input.queryState) {
    throw new AppError(
      "Missing OAuth state parameter or session cookie.",
      400,
      "GOOGLE_STATE_MISSING"
    );
  }

  const config = getGoogleOAuthConfig();

  let decryptedJson: string;
  try {
    decryptedJson = decryptSecretWithKey(
      input.encryptedCookie,
      config.GOOGLE_TOKEN_ENCRYPTION_KEY
    );
  } catch {
    throw new AppError("Invalid OAuth state cookie.", 400, "GOOGLE_STATE_INVALID");
  }

  let parsedPayload: z.infer<typeof googleOAuthStatePayloadSchema>;
  try {
    parsedPayload = googleOAuthStatePayloadSchema.parse(JSON.parse(decryptedJson));
  } catch {
    throw new AppError("Malformed OAuth state payload.", 400, "GOOGLE_STATE_INVALID");
  }

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  if (parsedPayload.expiresAt <= now) {
    throw new AppError(
      "OAuth session expired. Please try connecting again.",
      400,
      "GOOGLE_STATE_EXPIRED"
    );
  }

  if (input.currentUserId && parsedPayload.userId !== input.currentUserId) {
    logger.warn(
      { event: "GOOGLE_OAUTH_USER_MISMATCH", currentUserId: input.currentUserId },
      "Google OAuth callback rejected due to user mismatch"
    );
    throw new AppError(
      "OAuth session does not match the current user.",
      403,
      "GOOGLE_STATE_USER_MISMATCH"
    );
  }

  if (
    parsedPayload.ownershipType !== scope.ownershipType ||
    parsedPayload.customerId !== scope.customerId
  ) {
    throw new AppError(
      "OAuth session does not match the target ownership scope.",
      403,
      "GOOGLE_STATE_SCOPE_MISMATCH"
    );
  }

  if (!timingSafeStringEqual(parsedPayload.state, input.queryState)) {
    throw new AppError(
      "OAuth state mismatch. Please restart the connection.",
      400,
      "GOOGLE_STATE_MISMATCH"
    );
  }

  const nonceHash = sha256Hex(input.queryState);
  const consumed = await consumeOAuthStateRecordAtomically({
    provider: "google",
    nonceHash,
    userId: parsedPayload.userId,
    ownershipScope: scope,
    now,
  });

  if (!consumed) {
    throw new AppError(
      "OAuth state has already been used or expired. Please restart the connection.",
      400,
      "GOOGLE_STATE_REPLAY"
    );
  }

  const [initiatingUser] = await db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.id, consumed.userId))
    .limit(1);

  if (!initiatingUser || initiatingUser.status !== "active") {
    logger.warn(
      { event: "GOOGLE_OAUTH_INACTIVE_USER", userId: consumed.userId },
      "Google OAuth callback rejected because initiating user is missing or inactive"
    );
    throw new AppError(
      "Initiating CRM user account is not active.",
      403,
      "GOOGLE_OAUTH_USER_INACTIVE"
    );
  }

  return { userId: consumed.userId };
}

/**
 * Handles the complete Google OAuth callback:
 * 1) Checks Google OAuth error params
 * 2) Validates encrypted state cookie & atomically consumes nonce, recovering initiating userId
 * 3) Exchanges single-use code for access + refresh tokens
 * 4) Verifies token audience & required Google Ads scope via tokeninfo
 * 5) Encrypts tokens with GOOGLE_TOKEN_ENCRYPTION_KEY & upserts scoped connection in DB transaction
 */
export async function completeGoogleOAuthCallback(
  input: {
    rawQuery: Record<string, string | undefined>;
    encryptedStateCookie: string | undefined;
    currentUserId?: string;
    ownershipScope: GoogleOwnershipScope;
  },
  deps?: GoogleOAuthDeps
) {
  const scope = googleOwnershipScopeSchema.parse(input.ownershipScope);
  const query = googleOAuthCallbackQuerySchema.parse(input.rawQuery);

  if (query.error) {
    logger.warn(
      { event: "GOOGLE_OAUTH_DENIED", error: query.error },
      "User denied or cancelled Google OAuth authorization"
    );
    throw new AppError(
      "Google authorization was cancelled or denied.",
      400,
      "GOOGLE_OAUTH_DENIED"
    );
  }

  const { userId: initiatingUserId } = await validateAndConsumeGoogleOAuthState(
    {
      encryptedCookie: input.encryptedStateCookie,
      queryState: query.state,
      currentUserId: input.currentUserId,
      expectedScope: scope,
    },
    deps
  );

  if (!query.code) {
    throw new AppError(
      "Authorization code is missing from Google callback.",
      400,
      "GOOGLE_CODE_MISSING"
    );
  }

  const config = getGoogleOAuthConfig();
  const tokenRes = await exchangeGoogleAuthCode(
    {
      code: query.code,
      clientId: config.GOOGLE_CLIENT_ID,
      clientSecret: config.GOOGLE_CLIENT_SECRET,
      redirectUri: config.GOOGLE_REDIRECT_URI,
    },
    deps?.fetchFn
  );

  const tokenInfo = await fetchGoogleTokenInfo(tokenRes.access_token, deps?.fetchFn);

  const tokenAudience = tokenInfo.aud || tokenInfo.azp;
  if (tokenAudience && tokenAudience !== config.GOOGLE_CLIENT_ID) {
    throw new AppError(
      "Google token audience mismatch. Check OAuth client configuration.",
      400,
      "GOOGLE_TOKEN_INVALID"
    );
  }

  const scopeString = tokenInfo.scope.trim() || tokenRes.scope?.trim() || query.scope?.trim() || "";
  const grantedScopes = scopeString
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!grantedScopes.includes(GOOGLE_ADS_REQUIRED_SCOPE)) {
    throw new AppError(
      "Google Ads API permission (adwords scope) was not granted. Please approve Google Ads access.",
      400,
      "GOOGLE_PERMISSIONS_MISSING"
    );
  }

  const idClaims = extractClaimsFromIdToken(tokenRes.id_token);
  const emailCandidate = tokenInfo.email ?? idClaims.email;
  const emailParsed = z.string().trim().email().safeParse(emailCandidate);
  const googleUserEmail = emailParsed.success ? emailParsed.data : null;
  const googleUserSubject = tokenInfo.sub ?? idClaims.sub ?? null;

  const existingConnection = await findGoogleConnection(scope);
  let encryptedRefreshToken: string | null = null;
  if (tokenRes.refresh_token) {
    encryptedRefreshToken = encryptSecretWithKey(
      tokenRes.refresh_token,
      config.GOOGLE_TOKEN_ENCRYPTION_KEY
    );
  } else if (!existingConnection?.refreshToken) {
    throw new AppError(
      "Google did not return an offline refresh token. Please remove prior app consent in your Google Account and reconnect.",
      400,
      "GOOGLE_REFRESH_TOKEN_MISSING"
    );
  }

  const encryptedAccessToken = encryptSecretWithKey(
    tokenRes.access_token,
    config.GOOGLE_TOKEN_ENCRYPTION_KEY
  );
  if (!encryptedAccessToken) {
    throw new AppError(
      "Failed to encrypt Google OAuth credentials.",
      500,
      "GOOGLE_ENCRYPTION_FAILED"
    );
  }

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  const tokenExpiresAt = new Date(now + tokenRes.expires_in * 1000);

  const metadata = googleConnectionMetadataSchema.parse({
    ownershipType: scope.ownershipType,
    mccCustomerId: config.GOOGLE_ADS_MCC_CUSTOMER_ID,
    googleUserEmail,
    googleUserSubject,
    grantedScopes,
    tokenType: "offline_oauth2",
    hasRefreshToken: true,
    lastTokenRefreshAt: now,
    lastHealthCheckAt: now,
    isMock: isGoogleMockModeEnabled() || undefined,
  });

  const displayName = googleUserEmail
    ? `Google Ads (${googleUserEmail})`
    : `Google Ads (MCC ${formatMccCustomerId(config.GOOGLE_ADS_MCC_CUSTOMER_ID)})`;

  const saved = await upsertGoogleConnection({
    ownershipScope: scope,
    name: displayName,
    encryptedAccessToken,
    encryptedRefreshToken,
    tokenExpiresAt,
    metadataJson: JSON.stringify(metadata),
    connectedById: initiatingUserId,
  });

  await recordAuditLog({
    userId: initiatingUserId,
    action: "advertising:google_connected",
    entityType: "ad_platform_connections",
    entityId: saved.id,
    newData: {
      ownershipType: scope.ownershipType,
      customerId: scope.customerId,
      mccCustomerId: config.GOOGLE_ADS_MCC_CUSTOMER_ID,
      googleUserEmail,
      grantedScopes,
    },
  });

  return saved;
}

/**
 * Returns a valid plaintext Google access token for server-side API calls,
 * automatically refreshing short-lived tokens using the stored encrypted refresh token.
 * Marks the connection expired and logs an audit entry if consent was revoked (invalid_grant).
 */
export async function getValidGoogleAccessToken(
  ownershipScope: GoogleOwnershipScope,
  options?: { forceRefresh?: boolean; triggeredByUserId?: string },
  deps?: GoogleOAuthDeps
): Promise<string> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);

  if (!connection || connection.status === "disconnected" || !connection.accessToken) {
    throw new AppError("Google Ads is not connected.", 400, "GOOGLE_NOT_CONNECTED");
  }

  const config = getGoogleOAuthConfig();
  const now = deps?.nowFn ? deps.nowFn() : Date.now();

  let currentAccessToken: string;
  try {
    currentAccessToken = decryptSecretWithKey(
      connection.accessToken,
      config.GOOGLE_TOKEN_ENCRYPTION_KEY
    );
  } catch {
    await markGoogleConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "error",
      errorMessage: "Stored Google credentials could not be decrypted. Please reconnect.",
    });
    throw new AppError(
      "Stored Google credentials could not be decrypted. Please reconnect.",
      500,
      "GOOGLE_DECRYPTION_FAILED"
    );
  }

  const expiresAtMs = connection.tokenExpiresAt?.getTime() ?? 0;
  const isFresh =
    !options?.forceRefresh &&
    connection.status === "connected" &&
    expiresAtMs > now + GOOGLE_TOKEN_REFRESH_BUFFER_MS;

  if (isFresh) {
    return currentAccessToken;
  }

  if (!connection.refreshToken) {
    await markGoogleConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "expired",
      errorMessage: "Google refresh token is missing. Please reconnect Google Ads.",
      metadataPatch: { hasRefreshToken: false },
    });
    throw new AppError(
      "Google refresh token is missing. Please reconnect Google Ads.",
      401,
      "GOOGLE_CONSENT_REVOKED"
    );
  }

  let plainRefreshToken: string;
  try {
    plainRefreshToken = decryptSecretWithKey(
      connection.refreshToken,
      config.GOOGLE_TOKEN_ENCRYPTION_KEY
    );
  } catch {
    await markGoogleConnectionStatus({
      connectionId: connection.id,
      ownershipScope: scope,
      status: "error",
      errorMessage: "Stored Google refresh token could not be decrypted. Please reconnect.",
    });
    throw new AppError(
      "Stored Google refresh token could not be decrypted. Please reconnect.",
      500,
      "GOOGLE_DECRYPTION_FAILED"
    );
  }

  try {
    const refreshed = await refreshGoogleAccessToken(
      {
        refreshToken: plainRefreshToken,
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
      },
      deps?.fetchFn
    );

    const encryptedAccessToken = encryptSecretWithKey(
      refreshed.access_token,
      config.GOOGLE_TOKEN_ENCRYPTION_KEY
    );
    const encryptedRotatedRefreshToken = refreshed.refresh_token
      ? encryptSecretWithKey(refreshed.refresh_token, config.GOOGLE_TOKEN_ENCRYPTION_KEY)
      : null;

    const newExpiresAt = new Date(now + refreshed.expires_in * 1000);

    await updateGoogleRefreshedTokens({
      connectionId: connection.id,
      ownershipScope: scope,
      encryptedAccessToken,
      encryptedRefreshToken: encryptedRotatedRefreshToken,
      tokenExpiresAt: newExpiresAt,
      metadataPatch: {
        hasRefreshToken: true,
        lastTokenRefreshAt: now,
        lastHealthCheckAt: now,
      },
    });

    if (options?.triggeredByUserId) {
      await recordAuditLog({
        userId: options.triggeredByUserId,
        action: "advertising:google_token_refreshed",
        entityType: "ad_platform_connections",
        entityId: connection.id,
        newData: {
          ownershipType: scope.ownershipType,
          customerId: scope.customerId,
          tokenExpiresAt: newExpiresAt.toISOString(),
        },
      });
    }

    return refreshed.access_token;
  } catch (error) {
    if (error instanceof GoogleOAuthError && error.isInvalidGrant) {
      await markGoogleConnectionStatus({
        connectionId: connection.id,
        ownershipScope: scope,
        status: "expired",
        errorMessage:
          "Google authorization was revoked or expired. Please reconnect Google Ads.",
        metadataPatch: {
          hasRefreshToken: false,
          lastHealthCheckAt: now,
        },
      });

      await recordAuditLog({
        userId: options?.triggeredByUserId ?? connection.connectedById,
        action: "advertising:google_token_revoked",
        entityType: "ad_platform_connections",
        entityId: connection.id,
        newData: {
          ownershipType: scope.ownershipType,
          customerId: scope.customerId,
          reason: "invalid_grant",
        },
      });
    }
    throw error;
  }
}

/**
 * Returns safe, non-secret Google Ads connection health & token lifecycle status.
 */
export async function getGoogleConnectionHealth(
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<GoogleConnectionHealthSnapshot> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const [connection, recoveryMetrics] = await Promise.all([
    findGoogleConnection(scope),
    getGoogleRecoveryHealthMetrics(scope),
  ]);
  const now = deps?.nowFn ? deps.nowFn() : Date.now();

  if (!connection) {
    return {
      connectionId: null,
      status: "missing",
      healthState: "disconnected",
      mccCustomerId: null,
      mccDescriptiveName: null,
      mccVerifiedAt: null,
      mccVerificationError: null,
      googleUserEmail: null,
      grantedScopes: [],
      hasRefreshToken: false,
      tokenExpiresAt: null,
      expiresInSeconds: null,
      lastTokenRefreshAt: null,
      lastHealthCheckAt: null,
      errorMessage: null,
      updatedAt: null,
      ...recoveryMetrics,
    };
  }

  const meta = parseGoogleMetadata(connection.metadata);
  const hasRefreshToken = Boolean(connection.refreshToken) && (meta?.hasRefreshToken ?? true);
  const expiresAtMs = connection.tokenExpiresAt?.getTime() ?? null;
  const expiresInSeconds =
    expiresAtMs !== null ? Math.max(0, Math.floor((expiresAtMs - now) / 1000)) : null;

  let healthState: GoogleHealthState;
  if (connection.status === "disconnected") {
    healthState = "disconnected";
  } else if (connection.status === "expired") {
    healthState = "expired";
  } else if (connection.status === "error") {
    healthState = "error";
  } else if (recoveryMetrics.rateLimitResetAt && recoveryMetrics.rateLimitResetAt.getTime() > now) {
    healthState = "rate_limited";
  } else if (expiresAtMs !== null && expiresAtMs <= now) {
    healthState = hasRefreshToken ? "expiring_soon" : "expired";
  } else if (expiresAtMs !== null && expiresAtMs <= now + GOOGLE_TOKEN_REFRESH_BUFFER_MS) {
    healthState = "expiring_soon";
  } else {
    healthState = "healthy";
  }

  return {
    connectionId: connection.id,
    status: connection.status,
    healthState,
    mccCustomerId: meta?.mccCustomerId ?? null,
    mccDescriptiveName: meta?.mccDescriptiveName ?? null,
    mccVerifiedAt: meta?.mccVerifiedAt ?? null,
    mccVerificationError: meta?.mccVerificationError ?? null,
    googleUserEmail: meta?.googleUserEmail ?? null,
    grantedScopes: meta?.grantedScopes ?? [],
    hasRefreshToken,
    tokenExpiresAt: connection.tokenExpiresAt,
    expiresInSeconds,
    lastTokenRefreshAt: meta?.lastTokenRefreshAt ?? null,
    lastHealthCheckAt: meta?.lastHealthCheckAt ?? null,
    errorMessage: connection.errorMessage,
    updatedAt: connection.updatedAt,
    ...recoveryMetrics,
  };
}

/**
 * Forces a token refresh and returns the updated safe connection health snapshot.
 */
export async function refreshGoogleConnectionTokens(
  currentUserId: string,
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<GoogleConnectionHealthSnapshot> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  await getValidGoogleAccessToken(
    scope,
    { forceRefresh: true, triggeredByUserId: currentUserId },
    deps
  );
  return getGoogleConnectionHealth(scope, deps);
}

/**
 * Actively validates a stored Google connection (refreshing if needed) and updates health check timestamp.
 */
export async function validateStoredGoogleConnection(
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<GoogleConnectionHealthSnapshot> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const connection = await findGoogleConnection(scope);
  if (!connection || connection.status === "disconnected") {
    return getGoogleConnectionHealth(scope, deps);
  }

  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  await getValidGoogleAccessToken(scope, { forceRefresh: false }, deps);
  await markGoogleConnectionStatus({
    connectionId: connection.id,
    ownershipScope: scope,
    status: "connected",
    errorMessage: null,
    metadataPatch: { lastHealthCheckAt: now },
  });

  return getGoogleConnectionHealth(scope, deps);
}

/**
 * Disconnects the scoped Google connection: performs best-effort remote revocation,
 * clears credentials to NULL inside a DB transaction, and writes an audit log entry.
 */
export async function disconnectGoogleIntegration(
  currentUserId: string,
  ownershipScope: GoogleOwnershipScope,
  deps?: GoogleOAuthDeps
): Promise<{ disconnected: boolean; remoteRevoked: boolean }> {
  const scope = googleOwnershipScopeSchema.parse(ownershipScope);
  const existing = await findGoogleConnection(scope);

  let remoteRevoked = false;
  if (existing && (existing.refreshToken || existing.accessToken)) {
    try {
      const config = getGoogleOAuthConfig();
      const encryptedCandidate = existing.refreshToken ?? existing.accessToken;
      if (encryptedCandidate) {
        const plainToken = decryptSecretWithKey(
          encryptedCandidate,
          config.GOOGLE_TOKEN_ENCRYPTION_KEY
        );
        const revokeRes = await revokeGoogleToken(plainToken, deps?.fetchFn);
        remoteRevoked = revokeRes.revoked;
      }
    } catch {
      logger.warn(
        { event: "GOOGLE_DISCONNECT_REVOKE_SKIPPED", connectionId: existing.id },
        "Skipped remote Google token revocation during disconnect; proceeding with local clear"
      );
    }
  }

  const disconnected = await disconnectGoogleConnection(scope);

  if (disconnected) {
    await recordAuditLog({
      userId: currentUserId,
      action: "advertising:google_disconnected",
      entityType: "ad_platform_connections",
      entityId: disconnected.id,
      newData: {
        ownershipType: scope.ownershipType,
        customerId: scope.customerId,
        status: "disconnected",
        remoteRevoked,
      },
    });
  }

  return {
    disconnected: Boolean(disconnected),
    remoteRevoked,
  };
}

/**
 * Executes a Google Ads API operation with a valid OAuth token and performs
 * a single forced token refresh retry if Google responds with 401 UNAUTHENTICATED.
 */
export async function runWithGoogleAuthRetry<T>(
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
