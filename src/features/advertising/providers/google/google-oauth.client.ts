import type { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { sanitizeUrlForLog } from "@/lib/api/withErrorHandling";
import {
  GOOGLE_API_TIMEOUT_MS,
  GOOGLE_OAUTH_REVOKE_URL,
  GOOGLE_OAUTH_TOKENINFO_URL,
  GOOGLE_OAUTH_TOKEN_URL,
} from "../../constants/google.constants";
import { isGoogleMockModeEnabled } from "../../services/__mocks__/google-mock-config";
import { handleMockGoogleOAuthRequest } from "../../services/__mocks__/google-ads-api.mock";
import {
  googleOAuthErrorResponseSchema,
  googleTokenExchangeResponseSchema,
  googleTokenInfoResponseSchema,
  type GoogleTokenExchangeResponse,
  type GoogleTokenInfoResponse,
} from "../../schemas/google-oauth.schema";

export type FetchLike = typeof fetch;

export interface GoogleOAuthErrorDetails {
  googleErrorCode?: string;
  isInvalidGrant?: boolean;
  isInvalidClient?: boolean;
  isTransient?: boolean;
}

export class GoogleOAuthError extends AppError {
  public readonly googleErrorCode?: string;
  public readonly isInvalidGrant: boolean;
  public readonly isInvalidClient: boolean;
  public readonly isTransient: boolean;

  constructor(
    message: string,
    statusCode: number,
    errorCode: string,
    details?: GoogleOAuthErrorDetails
  ) {
    super(message, statusCode, errorCode);
    this.name = "GoogleOAuthError";
    this.googleErrorCode = details?.googleErrorCode;
    this.isInvalidGrant = Boolean(details?.isInvalidGrant);
    this.isInvalidClient = Boolean(details?.isInvalidClient);
    this.isTransient = Boolean(details?.isTransient);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  operation: string,
  fetchFn: FetchLike = globalThis.fetch
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GOOGLE_API_TIMEOUT_MS);

  try {
    if (fetchFn === globalThis.fetch && isGoogleMockModeEnabled()) {
      return await handleMockGoogleOAuthRequest(url, {
        ...init,
        signal: controller.signal,
      });
    }
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    logger.warn(
      {
        event: "GOOGLE_OAUTH_NETWORK_ERROR",
        operation,
        url: sanitizeUrlForLog(url),
        isAbort,
      },
      isAbort
        ? `Google OAuth request timed out during ${operation}`
        : `Google OAuth network failure during ${operation}`
    );

    throw new GoogleOAuthError(
      isAbort
        ? "Timed out reaching Google OAuth servers. Please try again."
        : "Unable to reach Google OAuth servers. Please try again.",
      502,
      isAbort ? "GOOGLE_OAUTH_TIMEOUT" : "GOOGLE_OAUTH_UNAVAILABLE",
      { isTransient: true }
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

async function parseGoogleJsonResponse<T>(
  response: Response,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  operation: string
): Promise<T> {
  const rawBody = await response.text().catch(() => "");
  let jsonBody: unknown = null;
  if (rawBody) {
    try {
      jsonBody = JSON.parse(rawBody);
    } catch {
      jsonBody = null;
    }
  }

  if (!response.ok) {
    const parsedErr = googleOAuthErrorResponseSchema.safeParse(jsonBody);
    const googleError = parsedErr.success ? parsedErr.data.error : undefined;
    const googleDesc = parsedErr.success ? parsedErr.data.error_description : undefined;

    const isInvalidGrant = googleError === "invalid_grant";
    const isInvalidClient =
      googleError === "invalid_client" || googleError === "unauthorized_client";
    const isTransient = response.status === 429 || response.status >= 500;

    logger.warn(
      {
        event: "GOOGLE_OAUTH_API_ERROR",
        operation,
        status: response.status,
        googleError,
        isInvalidGrant,
        isInvalidClient,
        isTransient,
      },
      `Google OAuth error during ${operation}`
    );

    if (isInvalidGrant) {
      throw new GoogleOAuthError(
        "Google authorization was revoked or expired. Please reconnect Google Ads.",
        401,
        "GOOGLE_CONSENT_REVOKED",
        { googleErrorCode: googleError, isInvalidGrant: true }
      );
    }

    if (isInvalidClient) {
      throw new GoogleOAuthError(
        "Google OAuth client credentials are invalid on the server.",
        500,
        "GOOGLE_CONFIG_ERROR",
        { googleErrorCode: googleError, isInvalidClient: true }
      );
    }

    if (isTransient) {
      throw new GoogleOAuthError(
        "Google OAuth service is temporarily unavailable. Please try again.",
        502,
        "GOOGLE_OAUTH_UNAVAILABLE",
        { googleErrorCode: googleError, isTransient: true }
      );
    }

    throw new GoogleOAuthError(
      googleDesc || "Google OAuth request failed. Please try connecting again.",
      400,
      "GOOGLE_OAUTH_EXCHANGE_FAILED",
      { googleErrorCode: googleError }
    );
  }

  const parsed = schema.safeParse(jsonBody);
  if (!parsed.success) {
    logger.warn(
      {
        event: "GOOGLE_OAUTH_INVALID_RESPONSE",
        operation,
      },
      `Google OAuth response failed validation during ${operation}`
    );
    throw new GoogleOAuthError(
      "Unexpected response from Google OAuth servers.",
      502,
      "GOOGLE_OAUTH_INVALID_RESPONSE"
    );
  }

  return parsed.data;
}

/**
 * Exchanges a single-use authorization code for Google access & refresh tokens.
 * Never retried automatically because Google authorization codes are single-use.
 */
export async function exchangeGoogleAuthCode(
  input: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleTokenExchangeResponse> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });

  const response = await fetchWithTimeout(
    GOOGLE_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    },
    "code_exchange",
    fetchFn
  );

  return parseGoogleJsonResponse(response, googleTokenExchangeResponseSchema, "code_exchange");
}

/**
 * Uses a stored Google OAuth refresh token to obtain a fresh short-lived access token.
 */
export async function refreshGoogleAccessToken(
  input: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleTokenExchangeResponse> {
  const body = new URLSearchParams({
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    grant_type: "refresh_token",
  });

  const response = await fetchWithTimeout(
    GOOGLE_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    },
    "token_refresh",
    fetchFn
  );

  return parseGoogleJsonResponse(response, googleTokenExchangeResponseSchema, "token_refresh");
}

/**
 * Inspects a Google access token via oauth2.googleapis.com/tokeninfo to verify audience, scopes, and email.
 */
export async function fetchGoogleTokenInfo(
  accessToken: string,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleTokenInfoResponse> {
  const url = `${GOOGLE_OAUTH_TOKENINFO_URL}?${new URLSearchParams({ access_token: accessToken }).toString()}`;
  const response = await fetchWithTimeout(
    url,
    { method: "GET" },
    "tokeninfo",
    fetchFn
  );

  return parseGoogleJsonResponse(response, googleTokenInfoResponseSchema, "tokeninfo");
}

/**
 * Performs best-effort remote revocation of a Google OAuth token.
 * Never throws on network or remote errors so local disconnect can still proceed cleanly.
 */
export async function revokeGoogleToken(
  token: string,
  fetchFn: FetchLike = globalThis.fetch
): Promise<{ revoked: boolean }> {
  if (!token) return { revoked: false };

  try {
    const body = new URLSearchParams({ token });
    const response = await fetchWithTimeout(
      GOOGLE_OAUTH_REVOKE_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      "token_revoke",
      fetchFn
    );

    if (!response.ok) {
      logger.warn(
        {
          event: "GOOGLE_TOKEN_REVOKE_NON_OK",
          status: response.status,
        },
        "Best-effort Google token revocation returned non-OK status"
      );
      return { revoked: false };
    }

    return { revoked: true };
  } catch {
    logger.warn(
      { event: "GOOGLE_TOKEN_REVOKE_FAILED" },
      "Best-effort Google token revocation failed; continuing local disconnect"
    );
    return { revoked: false };
  }
}
