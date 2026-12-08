/**
 * Meta OAuth & Graph API constants for AHS CRM.
 * Covers Phase 2.2 OAuth and Phase 2.3 Asset Discovery.
 */

export const META_OAUTH_STATE_COOKIE = "meta_oauth_state";
export const META_OAUTH_STATE_TTL_SECONDS = 600;
export const META_OAUTH_CALLBACK_PATH = "/api/integrations/meta/callback";
export const META_GRAPH_API_TIMEOUT_MS = 10_000;
export const META_DEFAULT_GRAPH_API_VERSION = "v27.0";

export const META_OAUTH_DIALOG_BASE_URL = "https://www.facebook.com";
export const META_GRAPH_API_BASE_URL = "https://graph.facebook.com";

/**
 * Phase 2.3 Discovery pagination & rate-limiting bounds.
 */
export const META_DISCOVERY_PAGE_LIMIT = 100;
export const META_DISCOVERY_MAX_PAGES = 10;

export const META_DISCOVERY_RATE_LIMIT = {
  KEY: "meta_assets_discovery",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export const META_SAVE_ASSETS_RATE_LIMIT = {
  KEY: "meta_assets_save",
  LIMIT: 15,
  WINDOW_MS: 60_000,
} as const;

/**
 * Page tasks & scopes for separated General Readiness vs. Lead Ads Eligibility.
 */
export const META_PAGE_GENERAL_TASKS = ["MANAGE", "ADVERTISE"] as const;
export const META_PAGE_LEAD_ADS_REQUIRED_TASKS = ["MANAGE", "ADVERTISE"] as const;
export const META_PAGE_LEAD_ADS_REQUIRED_SCOPES = [
  "leads_retrieval",
  "pages_manage_ads",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_show_list",
] as const;

export const META_ACTIVE_AD_ACCOUNT_STATUS = 1;

export const META_AD_ACCOUNT_STATUS_LABELS: Record<number, string> = {
  1: "Active",
  2: "Disabled",
  3: "Unsettled",
  7: "Pending Risk Review",
  8: "Pending Settlement",
  9: "In Grace Period",
  100: "Pending Closure",
  101: "Closed",
  201: "Any Active",
  202: "Any Closed",
};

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

/**
 * Phase 2.4 Metadata Synchronization constants.
 */
export const META_SYNC_JOB_TYPE = "meta_metadata_sync";
export const META_SYNC_LEASE_TTL_MS = 5 * 60_000;
export const META_SYNC_PAGE_LIMIT = 100;
export const META_SYNC_MAX_PAGES = 20;

export const META_SYNC_RATE_LIMIT = {
  KEY: "meta_metadata_sync",
  LIMIT: 10,
  WINDOW_MS: 60_000,
} as const;

export const META_CAMPAIGN_FIELDS =
  "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time";
export const META_ADSET_FIELDS =
  "id,name,status,effective_status,campaign_id,optimization_goal,billing_event";
export const META_AD_FIELDS =
  "id,name,status,effective_status,adset_id,campaign_id,creative{id,object_story_spec}";
export const META_LEAD_FORM_FIELDS =
  "id,name,status,locale,leads_count,questions,created_time";

/**
 * Phase 2.5 Meta Webhook Infrastructure constants.
 */
export const META_LEAD_RETRIEVAL_JOB_TYPE = "meta_lead_retrieval";
export const META_WEBHOOK_SUBSCRIBED_FIELDS = ["leadgen"] as const;
export const META_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024; // 1 MB

export const META_WEBHOOK_VERIFY_RATE_LIMIT = {
  KEY: "meta_webhook_verify",
  LIMIT: 60,
  WINDOW_MS: 60_000,
} as const;

export const META_WEBHOOK_INGEST_RATE_LIMIT = {
  KEY: "meta_webhook_ingest",
  LIMIT: 300,
  WINDOW_MS: 60_000,
} as const;

export const META_WEBHOOK_SUBSCRIPTION_RATE_LIMIT = {
  KEY: "meta_webhook_subscription",
  LIMIT: 30,
  WINDOW_MS: 60_000,
} as const;

/**
 * Phase 2.6 Meta Lead Retrieval constants.
 */
export const META_LEAD_RETRIEVAL_FIELDS =
  "id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform";
export const META_LEAD_RETRIEVAL_LEASE_TTL_MS = 2 * 60_000;
export const META_LEAD_RETRIEVAL_BATCH_LIMIT = 20;
export const META_LEAD_RETRIEVAL_MAX_BATCH_LIMIT = 50;
export const META_LEAD_RETRIEVAL_FORM_PAGE_LIMIT = 100;
export const META_LEAD_RETRIEVAL_FORM_MAX_PAGES = 10;

export const META_LEAD_RETRIEVAL_RATE_LIMIT = {
  KEY: "meta_lead_retrieval",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export const META_TRANSIENT_GRAPH_ERROR_CODES = new Set<number>([1, 2, 4, 17, 32, 341, 613]);

/**
 * Phase 2.7 Meta Lead Processing & CRM Integration constants.
 */
export const META_LEAD_PROCESSING_JOB_TYPE = "meta_lead_processing";
export const META_LEAD_PROCESSING_LEASE_TTL_MS = 5 * 60_000;
export const META_LEAD_PROCESSING_BATCH_LIMIT = 25;
export const META_LEAD_PROCESSING_MAX_BATCH_LIMIT = 100;
export const META_LEAD_PROCESSING_MAX_RETRIES = 5;

export const META_LEAD_PROCESSING_RATE_LIMIT = {
  KEY: "meta_lead_processing",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

/**
 * Phase 2.8 Meta Synchronization and Recovery constants.
 */
export const META_RECONCILIATION_JOB_TYPE = "meta_reconciliation";
export const META_RECONCILIATION_LEASE_TTL_MS = 10 * 60_000;
export const META_RECONCILIATION_DEFAULT_INTERVAL_MINUTES = 15;
export const META_RECONCILIATION_DEFAULT_LOOKBACK_HOURS = 24;
export const META_RECONCILIATION_OVERLAP_MS = 15 * 60_000;
export const META_RECONCILIATION_MAX_FORMS_PER_RUN = 50;
export const META_RECONCILIATION_MAX_PAGES_PER_FORM = 5;

export const META_RATE_LIMIT_BACKOFF_BASE_MS = 60_000;
export const META_RATE_LIMIT_BACKOFF_MAX_MS = 30 * 60_000;
export const META_TRANSIENT_BACKOFF_MAX_MS = 5 * 60_000;

export const META_PERMISSION_ERROR_CODES = new Set<number>([10, 200]);

export const META_HEALTH_RATE_LIMIT = {
  KEY: "meta_health",
  LIMIT: 60,
  WINDOW_MS: 60_000,
} as const;

export const META_JOB_RETRY_RATE_LIMIT = {
  KEY: "meta_job_retry",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export const META_RECONCILE_RATE_LIMIT = {
  KEY: "meta_reconcile",
  LIMIT: 10,
  WINDOW_MS: 60_000,
} as const;

export function getMetaReconciliationLookbackHours(): number {
  const raw = Number(process.env.META_RECONCILIATION_LOOKBACK_HOURS);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 168) {
    return Math.floor(raw);
  }
  return META_RECONCILIATION_DEFAULT_LOOKBACK_HOURS;
}

export function getMetaReconciliationIntervalMinutes(): number {
  const raw = Number(process.env.META_RECONCILIATION_INTERVAL_MINUTES);
  if (Number.isFinite(raw) && raw >= 5 && raw <= 1440) {
    return Math.floor(raw);
  }
  return META_RECONCILIATION_DEFAULT_INTERVAL_MINUTES;
}
