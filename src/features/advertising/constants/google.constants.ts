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
  "https://www.googleapis.com/auth/userinfo.email",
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

export const GOOGLE_SYNC_JOB_TYPE = "google_metadata_sync";
export const GOOGLE_SYNC_LEASE_TTL_MS = 5 * 60_000;
export const GOOGLE_SYNC_PAGE_SIZE = 1000;
export const GOOGLE_SYNC_MAX_PAGES = 20;

export const GOOGLE_SYNC_RATE_LIMIT = {
  KEY: "google_metadata_sync",
  LIMIT: 10,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_ADS_CAMPAIGNS_GAQL =
  "SELECT campaign.id, campaign.resource_name, campaign.name, campaign.status, campaign.primary_status, campaign.advertising_channel_type, campaign.advertising_channel_sub_type, campaign.start_date_time, campaign.end_date_time, campaign_budget.id, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.total_amount_micros, campaign_budget.period FROM campaign WHERE campaign.status != 'REMOVED'";

export const GOOGLE_ADS_AD_GROUPS_GAQL =
  "SELECT ad_group.id, ad_group.resource_name, ad_group.name, ad_group.status, ad_group.primary_status, ad_group.type, campaign.id, campaign.resource_name FROM ad_group WHERE ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'";

export const GOOGLE_ADS_AD_GROUP_ADS_GAQL =
  "SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.primary_status, ad_group_ad.ad.id, ad_group_ad.ad.resource_name, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group.id, ad_group.resource_name, campaign.id FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'";

export const GOOGLE_ADS_LEAD_FORM_ASSETS_GAQL =
  "SELECT asset.id, asset.resource_name, asset.name, asset.type, asset.lead_form_asset.business_name, asset.lead_form_asset.headline, asset.lead_form_asset.description, asset.lead_form_asset.call_to_action_type, asset.lead_form_asset.call_to_action_description, asset.lead_form_asset.fields, asset.lead_form_asset.custom_question_fields, asset.lead_form_asset.privacy_policy_url, asset.lead_form_asset.post_submit_headline, asset.lead_form_asset.post_submit_description, asset.lead_form_asset.delivery_methods FROM asset WHERE asset.type = 'LEAD_FORM'";

export const GOOGLE_ADS_CAMPAIGN_LEAD_FORM_ASSETS_GAQL =
  "SELECT campaign_asset.resource_name, campaign_asset.campaign, campaign_asset.asset, campaign_asset.field_type, campaign_asset.status, campaign_asset.primary_status, campaign.id, asset.id FROM campaign_asset WHERE campaign_asset.field_type = 'LEAD_FORM' AND campaign_asset.status != 'REMOVED'";

export const GOOGLE_ADS_CUSTOMER_LEAD_FORM_ASSETS_GAQL =
  "SELECT customer_asset.resource_name, customer_asset.asset, customer_asset.field_type, customer_asset.status, customer_asset.primary_status, asset.id FROM customer_asset WHERE customer_asset.field_type = 'LEAD_FORM' AND customer_asset.status != 'REMOVED'";

export const GOOGLE_LEAD_RETRIEVAL_JOB_TYPE = "google_lead_retrieval";
export const GOOGLE_LEAD_RETRIEVAL_LEASE_TTL_MS = 2 * 60_000;
export const GOOGLE_LEAD_RETRIEVAL_BATCH_LIMIT = 20;
export const GOOGLE_LEAD_RETRIEVAL_MAX_BATCH_LIMIT = 50;

export const GOOGLE_LEAD_RETRIEVAL_RATE_LIMIT = {
  KEY: "google_lead_retrieval",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_LEAD_PROCESSING_JOB_TYPE = "google_lead_processing";
export const GOOGLE_LEAD_PROCESSING_LEASE_TTL_MS = 2 * 60_000;
export const GOOGLE_LEAD_PROCESSING_BATCH_LIMIT = 20;
export const GOOGLE_LEAD_PROCESSING_MAX_BATCH_LIMIT = 50;
export const GOOGLE_LEAD_PROCESSING_MAX_RETRIES = 5;

export const GOOGLE_LEAD_PROCESSING_RATE_LIMIT = {
  KEY: "google_lead_processing",
  LIMIT: 30,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_ADS_LEAD_FORM_SUBMISSION_FIELDS_SELECT =
  "SELECT lead_form_submission_data.id, lead_form_submission_data.resource_name, lead_form_submission_data.asset, lead_form_submission_data.campaign, lead_form_submission_data.ad_group, lead_form_submission_data.ad_group_ad, lead_form_submission_data.gclid, lead_form_submission_data.submission_date_time, lead_form_submission_data.lead_form_submission_fields, lead_form_submission_data.custom_lead_form_submission_fields FROM lead_form_submission_data";

export const GOOGLE_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024; // 1 MB

export const GOOGLE_WEBHOOK_INGEST_RATE_LIMIT = {
  KEY: "google_webhook_ingest",
  LIMIT: 300,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_RECONCILIATION_JOB_TYPE = "google_reconciliation";
export const GOOGLE_RECONCILIATION_LEASE_TTL_MS = 10 * 60_000;
export const GOOGLE_RECONCILIATION_DEFAULT_INTERVAL_MINUTES = 15;
export const GOOGLE_RECONCILIATION_DEFAULT_LOOKBACK_HOURS = 24;
export const GOOGLE_RECONCILIATION_OVERLAP_MS = 5 * 60_000;
export const GOOGLE_RECONCILIATION_MAX_ACCOUNTS_PER_RUN = 50;
export const GOOGLE_RECONCILIATION_MAX_PAGES_PER_ACCOUNT = 10;

export const GOOGLE_RECONCILE_RATE_LIMIT = {
  KEY: "google_reconcile",
  LIMIT: 10,
  WINDOW_MS: 60_000,
} as const;

export const GOOGLE_JOB_RETRY_RATE_LIMIT = {
  KEY: "google_job_retry",
  LIMIT: 20,
  WINDOW_MS: 60_000,
} as const;

export function getGoogleReconciliationIntervalMinutes(): number {
  const raw = process.env.GOOGLE_RECONCILIATION_INTERVAL_MINUTES;
  const parsed = raw ? Number(raw) : NaN;
  if (!Number.isFinite(parsed) || parsed < 5 || parsed > 1440) {
    return GOOGLE_RECONCILIATION_DEFAULT_INTERVAL_MINUTES;
  }
  return Math.floor(parsed);
}

export function getGoogleReconciliationLookbackHours(): number {
  const raw = process.env.GOOGLE_RECONCILIATION_LOOKBACK_HOURS;
  const parsed = raw ? Number(raw) : NaN;
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
    return GOOGLE_RECONCILIATION_DEFAULT_LOOKBACK_HOURS;
  }
  return Math.floor(parsed);
}
