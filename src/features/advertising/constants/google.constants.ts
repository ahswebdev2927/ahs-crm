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
