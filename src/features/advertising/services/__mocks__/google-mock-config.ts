import { AppError } from "@/lib/errors/AppError";
import { GOOGLE_ADS_DEFAULT_API_VERSION } from "../../constants/google.constants";

export const GOOGLE_MOCK_SCENARIOS = [
  "healthy",
  "empty_results",
  "partial_results",
  "rate_limited",
  "token_expired",
  "permission_denied",
  "access_level_test_only",
  "transient_server_error",
  "network_timeout",
  "invalid_page_token",
] as const;

export type GoogleMockScenario = (typeof GOOGLE_MOCK_SCENARIOS)[number];

export interface GoogleMockRuntimeState {
  scenario: GoogleMockScenario;
  /** Number of transient failures before succeeding when scenario is transient_server_error */
  transientFailuresRemaining: number;
}

const mockRuntimeState: GoogleMockRuntimeState = {
  scenario: "healthy",
  transientFailuresRemaining: 0,
};

/**
 * Returns true ONLY in development/test when mock mode is enabled.
 * Hard-disabled in production regardless of ADS_MOCK_MODE or GOOGLE_ADS_MOCK_MODE.
 * Supports shared ADS_MOCK_MODE=true with optional GOOGLE_ADS_MOCK_MODE override.
 */
export function isGoogleMockModeEnabled(): boolean {
  if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") {
    return false;
  }
  const googleOverride = process.env.GOOGLE_ADS_MOCK_MODE?.trim();
  if (googleOverride === "true") {
    return true;
  }
  if (googleOverride === "false") {
    return false;
  }
  return process.env.ADS_MOCK_MODE === "true";
}

/**
 * Guards dev/test-only Google Ads mock endpoints and actions.
 * Returns 404 when mock mode is disabled or in production.
 */
export function assertGoogleMockModeEnabled(): void {
  if (!isGoogleMockModeEnabled()) {
    throw new AppError("Not found", 404, "NOT_FOUND");
  }
}

export function getGoogleMockScenario(): GoogleMockScenario {
  return mockRuntimeState.scenario;
}

export function setGoogleMockScenario(
  scenario: GoogleMockScenario,
  options?: { transientFailures?: number }
): void {
  mockRuntimeState.scenario = scenario;
  mockRuntimeState.transientFailuresRemaining =
    scenario === "transient_server_error" ? (options?.transientFailures ?? 1) : 0;
}

export function getGoogleMockRuntimeState(): GoogleMockRuntimeState {
  return mockRuntimeState;
}

export function resetGoogleMockRuntimeState(): void {
  mockRuntimeState.scenario = "healthy";
  mockRuntimeState.transientFailuresRemaining = 0;
}

/**
 * Resolves server-side test credentials when running in Google Ads mock mode.
 * Never exposed to client components or browser responses.
 */
export function getGoogleMockServerCredentials() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID?.trim() || "mock_ahs_google_client_id.apps.googleusercontent.com",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || "mock_ahs_google_client_secret_32chars",
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI?.trim() || "http://localhost:3000/api/integrations/google/callback",
    mccCustomerId:
      process.env.GOOGLE_ADS_MCC_CUSTOMER_ID?.replace(/-/g, "").trim() || "1002003000",
    apiVersion: process.env.GOOGLE_ADS_API_VERSION?.trim() || GOOGLE_ADS_DEFAULT_API_VERSION,
    webhookSecret:
      process.env.GOOGLE_WEBHOOK_SECRET?.trim() || "mock_google_webhook_secret_ahs",
    accessToken: "mock_google_access_token_ahs_v26",
    refreshToken: "mock_google_refresh_token_ahs_v26",
    googleUserEmail: "ads-admin@ahs-mock.example.com",
  };
}
