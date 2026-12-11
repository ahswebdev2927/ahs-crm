import { AppError } from "@/lib/errors/AppError";

export const META_MOCK_SCENARIOS = [
  "healthy",
  "empty_results",
  "partial_results",
  "rate_limited",
  "token_expired",
  "permission_revoked",
  "transient_server_error",
  "network_timeout",
  "invalid_cursor",
] as const;

export type MetaMockScenario = (typeof META_MOCK_SCENARIOS)[number];

export interface MetaMockRuntimeState {
  scenario: MetaMockScenario;
  /** Number of transient failures before succeeding when scenario is transient_server_error */
  transientFailuresRemaining: number;
  /** Optional per-endpoint behavior override */
  subscribedPageIds: Set<string>;
}

const DEFAULT_SUBSCRIBED_PAGES = ["page_ahs_mock_01", "page_ahs_mock_02"];

const mockRuntimeState: MetaMockRuntimeState = {
  scenario: "healthy",
  transientFailuresRemaining: 0,
  subscribedPageIds: new Set(DEFAULT_SUBSCRIBED_PAGES),
};

/**
 * Returns true ONLY in development/test when META_MOCK_MODE=true.
 * Hard-disabled in production regardless of META_MOCK_MODE.
 */
export function isMetaMockModeEnabled(): boolean {
  if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") {
    return false;
  }
  return process.env.META_MOCK_MODE === "true";
}

/**
 * Guards dev/test-only mock endpoints and actions.
 * Returns 404 when mock mode is disabled or in production.
 */
export function assertMetaMockModeEnabled(): void {
  if (!isMetaMockModeEnabled()) {
    throw new AppError("Not found", 404, "NOT_FOUND");
  }
}

export function getMetaMockScenario(): MetaMockScenario {
  return mockRuntimeState.scenario;
}

export function setMetaMockScenario(
  scenario: MetaMockScenario,
  options?: { transientFailures?: number }
): void {
  mockRuntimeState.scenario = scenario;
  mockRuntimeState.transientFailuresRemaining =
    scenario === "transient_server_error" ? (options?.transientFailures ?? 1) : 0;
}

export function getMetaMockRuntimeState(): MetaMockRuntimeState {
  return mockRuntimeState;
}

export function resetMetaMockRuntimeState(): void {
  mockRuntimeState.scenario = "healthy";
  mockRuntimeState.transientFailuresRemaining = 0;
  mockRuntimeState.subscribedPageIds = new Set(DEFAULT_SUBSCRIBED_PAGES);
}

/**
 * Resolves server-side test credentials when running in mock mode.
 * Never exposed to client components or browser responses.
 */
export function getMetaMockServerCredentials() {
  return {
    appId: process.env.META_APP_ID?.trim() || "mock_ahs_meta_app_id",
    appSecret: process.env.META_APP_SECRET?.trim() || "mock_ahs_meta_app_secret_32chars_min",
    verifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN?.trim() || "mock_ahs_verify_token",
    graphApiVersion: process.env.META_GRAPH_API_VERSION?.trim() || "v27.0",
    userAccessToken: "mock_meta_user_access_token_ahs_v2",
    pageAccessTokens: {
      page_ahs_mock_01: "mock_meta_page_token_01",
      page_ahs_mock_02: "mock_meta_page_token_02",
    } as Record<string, string>,
  };
}
