/**
 * Google OAuth 2.0 & Google Ads API constants for AHS CRM.
 */

export const GOOGLE_OAUTH_STATE_COOKIE = "google_oauth_state";
export const GOOGLE_OAUTH_STATE_TTL_SECONDS = 600;
export const GOOGLE_OAUTH_CALLBACK_PATH = "/api/integrations/google/callback";

export const GOOGLE_OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_OAUTH_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
export const GOOGLE_OAUTH_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export const GOOGLE_ADS_API_BASE_URL = "https://googleads.googleapis.com";
export const GOOGLE_ADS_DEFAULT_API_VERSION = "v26";
export const GOOGLE_ADS_DISCOVERY_PAGE_SIZE = 1000;
export const GOOGLE_ADS_DISCOVERY_MAX_PAGES = 10;
export const GOOGLE_ADS_MAX_SELECTED_ACCOUNTS = 100;
export const GOOGLE_ADS_PROBE_CONCURRENCY = 5;

export const GOOGLE_ADS_CUSTOMER_CLIENT_GAQL =
  "SELECT customer_client.client_customer, customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.level, customer_client.manager, customer_client.status, customer_client.test_account FROM customer_client";

export const GOOGLE_ADS_CUSTOMER_PROBE_GAQL =
  "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.status, customer.manager, customer.test_account FROM customer LIMIT 1";

export const GOOGLE_API_TIMEOUT_MS = 10_000;
export const GOOGLE_TOKEN_REFRESH_BUFFER_MS = 5 * 60_000;

export const GOOGLE_ADS_REQUIRED_SCOPE = "https://www.googleapis.com/auth/adwords";
export const GOOGLE_OAUTH_SCOPES = [
  GOOGLE_ADS_REQUIRED_SCOPE,
  "openid",
  "email",
] as const;

export const GOOGLE_HEALTH_RATE_LIMIT = {
  KEY: "google_health",
  LIMIT: 60,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_REFRESH_RATE_LIMIT = {
  KEY: "google_token_refresh",
  LIMIT: 15,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_DISCOVERY_RATE_LIMIT = {
  KEY: "google_accounts_discovery",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_SAVE_ACCOUNTS_RATE_LIMIT = {
  KEY: "google_accounts_save",
  LIMIT: 15,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_VERIFY_ACCOUNTS_RATE_LIMIT = {
  KEY: "google_accounts_verify",
  LIMIT: 15,
  WINDOW_MS: 60_000,
} as const;
