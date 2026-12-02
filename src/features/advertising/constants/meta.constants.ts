/**
 * Meta OAuth & Graph API constants for AHS CRM.
 * Scoped to Phase 2.2 OAuth and secure connection management.
 */

export const META_OAUTH_STATE_COOKIE = "meta_oauth_state";
export const META_OAUTH_STATE_TTL_SECONDS = 600;
export const META_OAUTH_CALLBACK_PATH = "/api/integrations/meta/callback";
export const META_GRAPH_API_TIMEOUT_MS = 10_000;
export const META_DEFAULT_GRAPH_API_VERSION = "v27.0";

export const META_OAUTH_DIALOG_BASE_URL = "https://www.facebook.com";
export const META_GRAPH_API_BASE_URL = "https://graph.facebook.com";

/**
 * Six permissions configured in the Meta Login for Business configuration
 * (AHS_CRM_LEADS_LOGIN_TEST in dev; dedicated configuration in prod).
 */
export const META_CONFIGURED_SCOPES = [
  "ads_read",
  "leads_retrieval",
  "pages_manage_ads",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_show_list",
] as const;

/**
 * Conditional permissions not selected in the current configuration;
 * kept conditional on verified Phase 2.3–2.6 endpoint requirements.
 */
export const META_CONDITIONAL_SCOPES = [
  "ads_management",
  "business_management",
] as const;

export type MetaConfiguredScope = (typeof META_CONFIGURED_SCOPES)[number];
export type MetaConditionalScope = (typeof META_CONDITIONAL_SCOPES)[number];

/**
 * Resolves the configured Meta Graph API version, defaulting to v27.0.
 */
export function getMetaGraphApiVersion(): string {
  return process.env.META_GRAPH_API_VERSION?.trim() || META_DEFAULT_GRAPH_API_VERSION;
}
