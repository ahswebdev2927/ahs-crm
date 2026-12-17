import { AppError } from "@/lib/errors/AppError";
import { GoogleAdsApiError } from "../providers/google/google-ads.client";
import { GoogleOAuthError } from "../providers/google/google-oauth.client";
import { computeMetaRetryBackoffMs } from "./meta-backoff";

export type GoogleErrorOrigin =
  | "google_oauth"
  | "google_api"
  | "crm_processing"
  | "validation"
  | "unknown";

export type GoogleErrorCategory =
  | "consent_revoked"
  | "token_expired"
  | "access_level_error"
  | "permission_denied"
  | "rate_limited"
  | "transient_api"
  | "crm_failure"
  | "validation_failure"
  | "unknown";

export interface ClassifiedGoogleIntegrationError {
  origin: GoogleErrorOrigin;
  category: GoogleErrorCategory;
  errorCode: string;
  message: string;
  retryable: boolean;
  requiresReauthorization: boolean;
  isAccessLevelError: boolean;
  isPermissionDenied: boolean;
  isRateLimited: boolean;
  retryAfterMs: number | null;
}

const GOOGLE_OAUTH_REAUTH_CODES = new Set([
  "GOOGLE_CONSENT_REVOKED",
  "GOOGLE_TOKEN_DECRYPT_FAILED",
  "GOOGLE_REFRESH_TOKEN_MISSING",
  "GOOGLE_NOT_CONNECTED",
]);

const GOOGLE_ACCESS_LEVEL_CODES = new Set([
  "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
  "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
  "DEVELOPER_TOKEN_NOT_APPROVED",
  "DEVELOPER_TOKEN_PROHIBITED",
  "TEST_ACCOUNT_REQUIRED",
]);

const GOOGLE_PERMISSION_CODES = new Set([
  "GOOGLE_ADS_PERMISSION_DENIED",
  "USER_PERMISSION_DENIED",
  "CUSTOMER_NOT_ENABLED",
  "ACTION_NOT_PERMITTED",
]);

const GOOGLE_TRANSIENT_CODES = new Set([
  "GOOGLE_ADS_TRANSIENT_ERROR",
  "GOOGLE_ADS_API_TIMEOUT",
  "GOOGLE_API_TIMEOUT",
  "GOOGLE_OAUTH_TRANSIENT_ERROR",
]);

/**
 * Classifies an error or persisted error string into a structured Google vs. CRM origin and category.
 */
export function classifyGoogleIntegrationError(
  error: unknown,
  context?: { jobType?: string }
): ClassifiedGoogleIntegrationError {
  if (error instanceof GoogleAdsApiError) {
    if (error.isUnauthenticated) {
      return {
        origin: "google_oauth",
        category: "token_expired",
        errorCode: error.errorCode ?? "GOOGLE_ADS_UNAUTHENTICATED",
        message: error.message,
        retryable: false,
        requiresReauthorization: true,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (error.isAccessLevelError) {
      return {
        origin: "google_api",
        category: "access_level_error",
        errorCode: error.errorCode ?? "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
        message: error.message,
        retryable: false,
        requiresReauthorization: false,
        isAccessLevelError: true,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (error.isPermissionDenied) {
      return {
        origin: "google_api",
        category: "permission_denied",
        errorCode: error.errorCode ?? "GOOGLE_ADS_PERMISSION_DENIED",
        message: error.message,
        retryable: false,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: true,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (error.isRateLimited) {
      return {
        origin: "google_api",
        category: "rate_limited",
        errorCode: error.errorCode ?? "GOOGLE_ADS_RATE_LIMITED",
        message: error.message,
        retryable: true,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: true,
        retryAfterMs: error.retryAfterMs ?? null,
      };
    }

    if (error.isTransient) {
      return {
        origin: "google_api",
        category: "transient_api",
        errorCode: error.errorCode ?? "GOOGLE_ADS_TRANSIENT_ERROR",
        message: error.message,
        retryable: true,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    return {
      origin: "google_api",
      category: "unknown",
      errorCode: error.errorCode ?? "GOOGLE_ADS_API_ERROR",
      message: error.message,
      retryable: false,
      requiresReauthorization: false,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (error instanceof GoogleOAuthError) {
    const isRevoked =
      error.isInvalidGrant ||
      error.errorCode === "GOOGLE_CONSENT_REVOKED";
    return {
      origin: "google_oauth",
      category: isRevoked ? "consent_revoked" : "token_expired",
      errorCode: error.errorCode ?? "GOOGLE_OAUTH_ERROR",
      message: error.message,
      retryable: Boolean(error.isTransient),
      requiresReauthorization: isRevoked,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (error instanceof AppError) {
    const code = error.errorCode ?? "APP_ERROR";

    if (GOOGLE_OAUTH_REAUTH_CODES.has(code) || code === "GOOGLE_ADS_UNAUTHENTICATED") {
      return {
        origin: "google_oauth",
        category: code === "GOOGLE_CONSENT_REVOKED" ? "consent_revoked" : "token_expired",
        errorCode: code,
        message: error.message,
        retryable: false,
        requiresReauthorization: true,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (GOOGLE_ACCESS_LEVEL_CODES.has(code)) {
      return {
        origin: "google_api",
        category: "access_level_error",
        errorCode: code,
        message: error.message,
        retryable: false,
        requiresReauthorization: false,
        isAccessLevelError: true,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (GOOGLE_PERMISSION_CODES.has(code)) {
      return {
        origin: "google_api",
        category: "permission_denied",
        errorCode: code,
        message: error.message,
        retryable: false,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: true,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (code === "GOOGLE_ADS_RATE_LIMITED" || code === "RESOURCE_EXHAUSTED") {
      return {
        origin: "google_api",
        category: "rate_limited",
        errorCode: code,
        message: error.message,
        retryable: true,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: true,
        retryAfterMs: null,
      };
    }

    if (GOOGLE_TRANSIENT_CODES.has(code)) {
      return {
        origin: "google_api",
        category: "transient_api",
        errorCode: code,
        message: error.message,
        retryable: true,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (code === "VALIDATION_ERROR" || code === "GOOGLE_LEAD_VALIDATION_ERROR") {
      return {
        origin: "validation",
        category: "validation_failure",
        errorCode: code,
        message: error.message,
        retryable: false,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    if (context?.jobType === "google_lead_processing") {
      return {
        origin: "crm_processing",
        category: "crm_failure",
        errorCode: code,
        message: error.message,
        retryable: error.statusCode >= 500,
        requiresReauthorization: false,
        isAccessLevelError: false,
        isPermissionDenied: false,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown Google integration error.";

  return classifyPersistedErrorMessage(rawMessage, context);
}

/**
 * Classifies a persisted error string (from ad_sync_jobs.errorMessage or ad_platform_connections.errorMessage)
 * so health snapshots and failed job lists can distinguish Google OAuth/API failures from CRM processing failures.
 */
export function classifyPersistedErrorMessage(
  rawMessage: string,
  context?: { jobType?: string }
): ClassifiedGoogleIntegrationError {
  const msg = rawMessage.trim();
  const upper = msg.toUpperCase();

  if (
    upper.includes("GOOGLE_CONSENT_REVOKED") ||
    upper.includes("INVALID_GRANT") ||
    upper.includes("RECONNECT GOOGLE") ||
    upper.includes("CONSENT REVOKED") ||
    upper.includes("REFRESH TOKEN") ||
    upper.includes("UNAUTHENTICATED")
  ) {
    return {
      origin: "google_oauth",
      category: upper.includes("UNAUTHENTICATED") ? "token_expired" : "consent_revoked",
      errorCode: upper.includes("UNAUTHENTICATED")
        ? "GOOGLE_ADS_UNAUTHENTICATED"
        : "GOOGLE_CONSENT_REVOKED",
      message: msg,
      retryable: false,
      requiresReauthorization: true,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (
    upper.includes("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") ||
    upper.includes("DEVELOPER_TOKEN_NOT_APPROVED") ||
    upper.includes("DEVELOPER_TOKEN_PROHIBITED") ||
    upper.includes("GOOGLE_CLOUD_PROJECT_ACCESS_DENIED") ||
    upper.includes("TEST_ACCOUNT_REQUIRED") ||
    upper.includes("ONLY APPROVED FOR USE WITH TEST ACCOUNTS") ||
    upper.includes("CLOUD PROJECT API ACCESS LEVEL")
  ) {
    return {
      origin: "google_api",
      category: "access_level_error",
      errorCode: "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
      message: msg,
      retryable: false,
      requiresReauthorization: false,
      isAccessLevelError: true,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (
    upper.includes("USER_PERMISSION_DENIED") ||
    upper.includes("CUSTOMER_NOT_ENABLED") ||
    upper.includes("ACTION_NOT_PERMITTED") ||
    upper.includes("GOOGLE_ADS_PERMISSION_DENIED") ||
    upper.includes("PERMISSION TO ACCESS THIS GOOGLE ADS RESOURCE") ||
    upper.includes("CUSTOMER ACCOUNT IS NOT ENABLED")
  ) {
    return {
      origin: "google_api",
      category: "permission_denied",
      errorCode: "GOOGLE_ADS_PERMISSION_DENIED",
      message: msg,
      retryable: false,
      requiresReauthorization: false,
      isAccessLevelError: false,
      isPermissionDenied: true,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (
    upper.includes("RESOURCE_EXHAUSTED") ||
    upper.includes("GOOGLE_ADS_RATE_LIMITED") ||
    upper.includes("RATE LIMIT")
  ) {
    return {
      origin: "google_api",
      category: "rate_limited",
      errorCode: "GOOGLE_ADS_RATE_LIMITED",
      message: msg,
      retryable: true,
      requiresReauthorization: false,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: true,
      retryAfterMs: null,
    };
  }

  if (
    upper.includes("TRANSIENT") ||
    upper.includes("TIMEOUT") ||
    upper.includes("UNAVAILABLE") ||
    upper.includes("SQLITE_BUSY")
  ) {
    return {
      origin: context?.jobType === "google_lead_processing" ? "crm_processing" : "google_api",
      category: "transient_api",
      errorCode: "GOOGLE_ADS_TRANSIENT_ERROR",
      message: msg,
      retryable: true,
      requiresReauthorization: false,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  if (context?.jobType === "google_lead_processing") {
    return {
      origin: "crm_processing",
      category: "crm_failure",
      errorCode: "CRM_LEAD_PROCESSING_ERROR",
      message: msg,
      retryable: true,
      requiresReauthorization: false,
      isAccessLevelError: false,
      isPermissionDenied: false,
      isRateLimited: false,
      retryAfterMs: null,
    };
  }

  return {
    origin: "unknown",
    category: "unknown",
    errorCode: "GOOGLE_INTEGRATION_ERROR",
    message: msg,
    retryable: true,
    requiresReauthorization: false,
    isAccessLevelError: false,
    isPermissionDenied: false,
    isRateLimited: false,
    retryAfterMs: null,
  };
}

export function computeGoogleRetryBackoffMs(params: {
  retryCount: number;
  isRateLimited?: boolean;
  retryAfterMs?: number | null;
  jitterRatio?: number;
}): number {
  return computeMetaRetryBackoffMs(params);
}
