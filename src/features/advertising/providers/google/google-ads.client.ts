import type { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { sanitizeUrlForLog } from "@/lib/api/withErrorHandling";
import {
  GOOGLE_ADS_AD_GROUPS_GAQL,
  GOOGLE_ADS_AD_GROUP_ADS_GAQL,
  GOOGLE_ADS_API_BASE_URL,
  GOOGLE_ADS_CAMPAIGNS_GAQL,
  GOOGLE_ADS_CAMPAIGN_LEAD_FORM_ASSETS_GAQL,
  GOOGLE_ADS_CUSTOMER_CLIENT_GAQL,
  GOOGLE_ADS_CUSTOMER_LEAD_FORM_ASSETS_GAQL,
  GOOGLE_ADS_CUSTOMER_PROBE_GAQL,
  GOOGLE_ADS_DEFAULT_API_VERSION,
  GOOGLE_ADS_DISCOVERY_MAX_PAGES,
  GOOGLE_ADS_LEAD_FORM_ASSETS_GAQL,
  GOOGLE_ADS_LEAD_FORM_SUBMISSION_FIELDS_SELECT,
  GOOGLE_API_TIMEOUT_MS,
  GOOGLE_RECONCILIATION_MAX_PAGES_PER_ACCOUNT,
  GOOGLE_SYNC_MAX_PAGES,
} from "../../constants/google.constants";
import {
  googleAdsErrorResponseSchema,
  googleAdsSearchResponseSchema,
  googleCustomerClientSearchRowSchema,
  googleCustomerProbeRowSchema,
  googleListAccessibleCustomersResponseSchema,
  normalizeGoogleCustomerId,
  type NormalizedGoogleCustomerClient,
  type NormalizedGoogleCustomerProbe,
} from "../../schemas/google-discovery.schema";
import {
  googleAdGroupAdSearchRowSchema,
  googleAdGroupSearchRowSchema,
  googleCampaignLeadFormLinkRowSchema,
  googleCampaignSearchRowSchema,
  googleCustomerLeadFormLinkRowSchema,
  googleLeadFormAssetSearchRowSchema,
  type NormalizedGoogleAd,
  type NormalizedGoogleAdGroup,
  type NormalizedGoogleCampaign,
  type NormalizedGoogleCampaignLeadFormLink,
  type NormalizedGoogleCustomerLeadFormLink,
  type NormalizedGoogleLeadFormAsset,
} from "../../schemas/google-sync.schema";
import {
  googleLeadFormSubmissionRowSchema,
  googleLeadIdSchema,
  type NormalizedGoogleLeadSubmission,
} from "../../schemas/google-lead.schema";
import { isGoogleMockModeEnabled } from "../../services/__mocks__/google-mock-config";
import { handleMockGoogleAdsRequest } from "../../services/__mocks__/google-ads-api.mock";
import type { FetchLike } from "./google-oauth.client";

const MAX_GOOGLE_RATE_LIMIT_BACKOFF_MS = 15 * 60_000;

export interface GoogleAdsApiErrorDetails {
  googleStatus?: string;
  googleErrorReason?: string;
  isUnauthenticated?: boolean;
  isPermissionDenied?: boolean;
  isAccessLevelError?: boolean;
  isRateLimited?: boolean;
  isTransient?: boolean;
  retryAfterMs?: number | null;
}

export class GoogleAdsApiError extends AppError {
  public readonly googleStatus?: string;
  public readonly googleErrorReason?: string;
  public readonly isUnauthenticated: boolean;
  public readonly isPermissionDenied: boolean;
  public readonly isAccessLevelError: boolean;
  public readonly isRateLimited: boolean;
  public readonly isTransient: boolean;
  public readonly retryAfterMs: number | null;

  constructor(
    message: string,
    statusCode: number,
    errorCode: string,
    details?: GoogleAdsApiErrorDetails
  ) {
    super(message, statusCode, errorCode);
    this.name = "GoogleAdsApiError";
    this.googleStatus = details?.googleStatus;
    this.googleErrorReason = details?.googleErrorReason;
    this.isUnauthenticated = Boolean(details?.isUnauthenticated);
    this.isPermissionDenied = Boolean(details?.isPermissionDenied);
    this.isAccessLevelError = Boolean(details?.isAccessLevelError);
    this.isRateLimited = Boolean(details?.isRateLimited);
    this.isTransient = Boolean(details?.isTransient);
    this.retryAfterMs = details?.retryAfterMs ?? null;
  }
}

function buildGoogleAdsHeaders(input: {
  accessToken: string;
  loginCustomerId?: string;
  developerToken?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.accessToken}`,
    "Content-Type": "application/json",
  };
  if (input.loginCustomerId) {
    headers["login-customer-id"] = input.loginCustomerId;
  }
  if (input.developerToken) {
    headers["developer-token"] = input.developerToken;
  }
  return headers;
}

function parseRetryAfterMs(headers: Headers): number | null {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return null;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.max(1_000, Math.round(seconds * 1000)), MAX_GOOGLE_RATE_LIMIT_BACKOFF_MS);
  }

  const timestampMs = Date.parse(raw);
  if (Number.isFinite(timestampMs)) {
    const diff = timestampMs - Date.now();
    if (diff > 0) {
      return Math.min(Math.max(1_000, diff), MAX_GOOGLE_RATE_LIMIT_BACKOFF_MS);
    }
  }
  return null;
}

function extractGoogleErrorReason(
  parsed: z.infer<typeof googleAdsErrorResponseSchema> | null
): { reason?: string; errorCategory?: string } {
  const details = parsed?.error.details ?? [];
  for (const detail of details) {
    for (const entry of detail.errors ?? []) {
      const entries = Object.entries(entry.errorCode ?? {});
      if (entries.length > 0) {
        const [errorCategory, reason] = entries[0];
        return { errorCategory, reason };
      }
    }
  }
  return {};
}

function classifyAndThrowGoogleAdsError(
  status: number,
  headers: Headers,
  jsonBody: unknown,
  operation: string
): never {
  const parsedErr = googleAdsErrorResponseSchema.safeParse(jsonBody);
  const googleStatus = parsedErr.success ? parsedErr.data.error.status : undefined;
  const googleMessage = parsedErr.success ? parsedErr.data.error.message : undefined;
  const { errorCategory, reason } = extractGoogleErrorReason(
    parsedErr.success ? parsedErr.data : null
  );

  const normalizedReason = (reason ?? "").toUpperCase();
  const normalizedMessage = (googleMessage ?? "").toLowerCase();

  const isUnauthenticated =
    status === 401 ||
    googleStatus === "UNAUTHENTICATED" ||
    errorCategory === "authenticationError";

  const isAccessLevelError =
    normalizedReason === "DEVELOPER_TOKEN_NOT_APPROVED" ||
    normalizedReason === "DEVELOPER_TOKEN_PROHIBITED" ||
    normalizedReason === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" ||
    normalizedReason === "TEST_ACCOUNT_REQUIRED" ||
    normalizedMessage.includes("only approved for use with test accounts") ||
    normalizedMessage.includes("test account") && normalizedMessage.includes("approved");

  const isPermissionDenied =
    !isAccessLevelError &&
    (status === 403 ||
      googleStatus === "PERMISSION_DENIED" ||
      normalizedReason === "USER_PERMISSION_DENIED" ||
      normalizedReason === "CUSTOMER_NOT_ENABLED" ||
      normalizedReason === "ACTION_NOT_PERMITTED");

  const isRateLimited =
    status === 429 ||
    googleStatus === "RESOURCE_EXHAUSTED" ||
    errorCategory === "quotaError";

  const isTransient =
    status >= 500 ||
    googleStatus === "INTERNAL" ||
    googleStatus === "UNAVAILABLE" ||
    isRateLimited;

  const retryAfterMs = isRateLimited ? parseRetryAfterMs(headers) : null;

  logger.warn(
    {
      event: "GOOGLE_ADS_API_ERROR",
      operation,
      status,
      googleStatus,
      errorCategory,
      googleErrorReason: reason,
      isUnauthenticated,
      isAccessLevelError,
      isPermissionDenied,
      isRateLimited,
      isTransient,
    },
    `Google Ads API error during ${operation}`
  );

  if (isUnauthenticated) {
    throw new GoogleAdsApiError(
      "Google Ads authentication failed or access token expired. Reconnecting or refreshing token is required.",
      401,
      "GOOGLE_ADS_UNAUTHENTICATED",
      { googleStatus, googleErrorReason: reason, isUnauthenticated: true }
    );
  }

  if (isAccessLevelError) {
    throw new GoogleAdsApiError(
      "Google Cloud project API access level does not permit accessing this account (for example, Test access cannot query production accounts).",
      403,
      "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
      { googleStatus, googleErrorReason: reason, isAccessLevelError: true }
    );
  }

  if (isPermissionDenied) {
    throw new GoogleAdsApiError(
      normalizedReason === "CUSTOMER_NOT_ENABLED"
        ? "This Google Ads customer account is not enabled."
        : "The authorized Google account does not have permission to access this Google Ads resource.",
      403,
      "GOOGLE_ADS_PERMISSION_DENIED",
      { googleStatus, googleErrorReason: reason, isPermissionDenied: true }
    );
  }

  if (isRateLimited) {
    throw new GoogleAdsApiError(
      "Google Ads API rate limit reached. Please wait a moment and try again.",
      429,
      "GOOGLE_ADS_RATE_LIMITED",
      { googleStatus, googleErrorReason: reason, isRateLimited: true, isTransient: true, retryAfterMs }
    );
  }

  if (isTransient) {
    throw new GoogleAdsApiError(
      "Google Ads API is temporarily unavailable. Please try again shortly.",
      502,
      "GOOGLE_ADS_UNAVAILABLE",
      { googleStatus, googleErrorReason: reason, isTransient: true }
    );
  }

  throw new GoogleAdsApiError(
    googleMessage || `Google Ads API request failed during ${operation}.`,
    400,
    "GOOGLE_ADS_REQUEST_FAILED",
    { googleStatus, googleErrorReason: reason }
  );
}

async function executeGoogleAdsRequest<T>(
  url: string,
  init: RequestInit,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  options: { operation: string; allowRetry: boolean },
  fetchFn: FetchLike = globalThis.fetch
): Promise<T> {
  const safeUrl = sanitizeUrlForLog(url);
  const maxAttempts = options.allowRetry ? 2 : 1;
  let lastNetworkError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), GOOGLE_API_TIMEOUT_MS);

    try {
      const response =
        fetchFn === globalThis.fetch && isGoogleMockModeEnabled()
          ? await handleMockGoogleAdsRequest(url, {
              ...init,
              signal: controller.signal,
            })
          : await fetchFn(url, {
              ...init,
              signal: controller.signal,
            });

      const rawText = await response.text().catch(() => "");
      let jsonBody: unknown = null;
      if (rawText) {
        try {
          jsonBody = JSON.parse(rawText);
        } catch {
          jsonBody = null;
        }
      }

      if (!response.ok) {
        if (options.allowRetry && attempt < maxAttempts && response.status >= 500) {
          continue;
        }
        classifyAndThrowGoogleAdsError(
          response.status,
          response.headers,
          jsonBody,
          options.operation
        );
      }

      const parsed = schema.safeParse(jsonBody);
      if (!parsed.success) {
        logger.warn(
          { event: "GOOGLE_ADS_INVALID_RESPONSE", operation: options.operation, url: safeUrl },
          `Google Ads API returned unexpected payload during ${options.operation}`
        );
        throw new GoogleAdsApiError(
          "Unexpected response format from Google Ads API.",
          502,
          "GOOGLE_ADS_INVALID_RESPONSE"
        );
      }

      return parsed.data;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      lastNetworkError = error;
      if (options.allowRetry && attempt < maxAttempts) {
        continue;
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  const isAbort = lastNetworkError instanceof Error && lastNetworkError.name === "AbortError";
  logger.warn(
    {
      event: "GOOGLE_ADS_NETWORK_ERROR",
      operation: options.operation,
      url: safeUrl,
      isAbort,
    },
    isAbort
      ? `Google Ads API request timed out during ${options.operation}`
      : `Google Ads API network error during ${options.operation}`
  );

  throw new GoogleAdsApiError(
    isAbort
      ? "Timed out communicating with Google Ads API. Please try again."
      : "Unable to reach Google Ads API. Please try again.",
    isAbort ? 504 : 502,
    isAbort ? "GOOGLE_ADS_TIMEOUT" : "GOOGLE_ADS_UNAVAILABLE",
    { isTransient: true }
  );
}

export interface GoogleAdsClientAuthContext {
  apiVersion?: string;
  accessToken: string;
  developerToken?: string;
}

/**
 * Lists all Google Ads customer IDs directly accessible to the authorized OAuth user.
 * Note: Per Google Ads REST spec, login-customer-id is omitted on listAccessibleCustomers.
 */
export async function listAccessibleGoogleCustomers(
  auth: GoogleAdsClientAuthContext,
  fetchFn: FetchLike = globalThis.fetch
): Promise<{ resourceNames: string[]; customerIds: string[] }> {
  const version = auth.apiVersion || GOOGLE_ADS_DEFAULT_API_VERSION;
  const url = `${GOOGLE_ADS_API_BASE_URL}/${version}/customers:listAccessibleCustomers`;

  const response = await executeGoogleAdsRequest(
    url,
    {
      method: "GET",
      headers: buildGoogleAdsHeaders({
        accessToken: auth.accessToken,
        developerToken: auth.developerToken,
      }),
    },
    googleListAccessibleCustomersResponseSchema,
    { operation: "list_accessible_customers", allowRetry: true },
    fetchFn
  );

  const customerIds = Array.from(
    new Set(
      response.resourceNames
        .map((name) => normalizeGoogleCustomerId(name))
        .filter((id): id is string => id !== null)
    )
  );

  return {
    resourceNames: response.resourceNames,
    customerIds,
  };
}

export interface SearchGoogleAdsGaqlInput extends GoogleAdsClientAuthContext {
  customerId: string;
  loginCustomerId: string;
  query: string;
  operation: string;
  maxPages?: number;
}

/**
 * Executes a paginated GAQL query via POST /customers/{customerId}/googleAds:search.
 */
export async function searchGoogleAdsGaqlPaginated<T>(
  input: SearchGoogleAdsGaqlInput,
  rowSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fetchFn: FetchLike = globalThis.fetch
): Promise<{ items: T[]; truncated: boolean; pagesFetched: number }> {
  const version = input.apiVersion || GOOGLE_ADS_DEFAULT_API_VERSION;
  const normalizedTargetId = normalizeGoogleCustomerId(input.customerId);
  const normalizedLoginId = normalizeGoogleCustomerId(input.loginCustomerId);

  if (!normalizedTargetId || !normalizedLoginId) {
    throw new AppError(
      "Google Ads customer ID must be a valid 10-digit ID.",
      400,
      "GOOGLE_CUSTOMER_ID_INVALID"
    );
  }

  const maxPages = input.maxPages ?? GOOGLE_ADS_DISCOVERY_MAX_PAGES;
  const url = `${GOOGLE_ADS_API_BASE_URL}/${version}/customers/${normalizedTargetId}/googleAds:search`;

  const items: T[] = [];
  let pageToken: string | undefined;
  let pagesFetched = 0;
  let truncated = false;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const bodyPayload: Record<string, unknown> = {
      query: input.query,
    };
    if (pageToken) {
      bodyPayload.pageToken = pageToken;
    }

    const page = await executeGoogleAdsRequest(
      url,
      {
        method: "POST",
        headers: buildGoogleAdsHeaders({
          accessToken: input.accessToken,
          loginCustomerId: normalizedLoginId,
          developerToken: input.developerToken,
        }),
        body: JSON.stringify(bodyPayload),
      },
      googleAdsSearchResponseSchema,
      { operation: input.operation, allowRetry: true },
      fetchFn
    );

    for (const rawRow of page.results) {
      const parsedRow = rowSchema.safeParse(rawRow);
      if (parsedRow.success) {
        items.push(parsedRow.data);
      } else {
        logger.warn(
          { event: "GOOGLE_ADS_SKIPPED_MALFORMED_ROW", operation: input.operation },
          `Skipped malformed row in ${input.operation}`
        );
      }
    }

    pagesFetched += 1;

    if (!page.nextPageToken) {
      break;
    }

    if (pageIndex === maxPages - 1) {
      truncated = true;
      break;
    }

    pageToken = page.nextPageToken;
  }

  return { items, truncated, pagesFetched };
}

/**
 * Discovers the MCC root (level 0) and all subordinate accounts (level >= 1) via customer_client.
 */
export async function discoverMccCustomerClients(
  input: GoogleAdsClientAuthContext & { mccCustomerId: string },
  fetchFn: FetchLike = globalThis.fetch
): Promise<{
  items: NormalizedGoogleCustomerClient[];
  truncated: boolean;
  pagesFetched: number;
}> {
  return searchGoogleAdsGaqlPaginated(
    {
      apiVersion: input.apiVersion,
      accessToken: input.accessToken,
      developerToken: input.developerToken,
      customerId: input.mccCustomerId,
      loginCustomerId: input.mccCustomerId,
      query: GOOGLE_ADS_CUSTOMER_CLIENT_GAQL,
      operation: "discover_mcc_customer_clients",
    },
    googleCustomerClientSearchRowSchema,
    fetchFn
  );
}

/**
 * Probes live accessibility of a single child Google Ads customer account under the MCC.
 */
export async function probeGoogleChildCustomer(
  input: GoogleAdsClientAuthContext & {
    mccCustomerId: string;
    childCustomerId: string;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<NormalizedGoogleCustomerProbe> {
  const res = await searchGoogleAdsGaqlPaginated(
    {
      apiVersion: input.apiVersion,
      accessToken: input.accessToken,
      developerToken: input.developerToken,
      customerId: input.childCustomerId,
      loginCustomerId: input.mccCustomerId,
      query: GOOGLE_ADS_CUSTOMER_PROBE_GAQL,
      operation: "probe_child_customer",
      maxPages: 1,
    },
    googleCustomerProbeRowSchema,
    fetchFn
  );

  if (res.items.length === 0) {
    throw new GoogleAdsApiError(
      `Google Ads child account ${input.childCustomerId} returned no customer record.`,
      403,
      "GOOGLE_ADS_PERMISSION_DENIED",
      { isPermissionDenied: true }
    );
  }

  return res.items[0];
}

export interface GoogleAdsChildQueryInput extends GoogleAdsClientAuthContext {
  mccCustomerId: string;
  childCustomerId: string;
  maxPages?: number;
}

export interface GoogleAdsPaginatedResult<T> {
  items: T[];
  truncated: boolean;
  pagesFetched: number;
}

function runChildGaqlQuery<T>(
  input: GoogleAdsChildQueryInput,
  query: string,
  operation: string,
  rowSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<T>> {
  return searchGoogleAdsGaqlPaginated(
    {
      apiVersion: input.apiVersion,
      accessToken: input.accessToken,
      developerToken: input.developerToken,
      customerId: input.childCustomerId,
      loginCustomerId: input.mccCustomerId,
      query,
      operation,
      maxPages: input.maxPages ?? GOOGLE_SYNC_MAX_PAGES,
    },
    rowSchema,
    fetchFn
  );
}

/**
 * Fetches all non-REMOVED campaigns and their attached budget metadata for a Google Ads child account.
 */
export function fetchGoogleCampaigns(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleCampaign>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_CAMPAIGNS_GAQL,
    "fetch_google_campaigns",
    googleCampaignSearchRowSchema,
    fetchFn
  );
}

/**
 * Fetches all non-REMOVED ad groups belonging to non-REMOVED campaigns for a Google Ads child account.
 */
export function fetchGoogleAdGroups(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleAdGroup>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_AD_GROUPS_GAQL,
    "fetch_google_ad_groups",
    googleAdGroupSearchRowSchema,
    fetchFn
  );
}

/**
 * Fetches all non-REMOVED ads inside active/paused ad groups and campaigns for a Google Ads child account.
 */
export function fetchGoogleAds(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleAd>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_AD_GROUP_ADS_GAQL,
    "fetch_google_ads",
    googleAdGroupAdSearchRowSchema,
    fetchFn
  );
}

/**
 * Fetches all LEAD_FORM assets defined in a Google Ads child account.
 */
export function fetchGoogleLeadFormAssets(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleLeadFormAsset>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_LEAD_FORM_ASSETS_GAQL,
    "fetch_google_lead_form_assets",
    googleLeadFormAssetSearchRowSchema,
    fetchFn
  );
}

/**
 * Fetches campaign-level LEAD_FORM asset associations (campaign_asset) for a Google Ads child account.
 */
export function fetchGoogleCampaignLeadFormLinks(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleCampaignLeadFormLink>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_CAMPAIGN_LEAD_FORM_ASSETS_GAQL,
    "fetch_google_campaign_lead_form_links",
    googleCampaignLeadFormLinkRowSchema,
    fetchFn
  );
}

/**
 * Fetches account-level LEAD_FORM asset associations (customer_asset) for a Google Ads child account.
 */
export function fetchGoogleCustomerLeadFormLinks(
  input: GoogleAdsChildQueryInput,
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleCustomerLeadFormLink>> {
  return runChildGaqlQuery(
    input,
    GOOGLE_ADS_CUSTOMER_LEAD_FORM_ASSETS_GAQL,
    "fetch_google_customer_lead_form_links",
    googleCustomerLeadFormLinkRowSchema,
    fetchFn
  );
}

/**
 * Fetches a single Google Lead Form submission from `lead_form_submission_data` by lead ID.
 * Returns `null` when the submission is not found or outside the 60-day retention window.
 */
export async function fetchGoogleLeadFormSubmissionById(
  input: GoogleAdsChildQueryInput & { leadId: string },
  fetchFn: FetchLike = globalThis.fetch
): Promise<NormalizedGoogleLeadSubmission | null> {
  const parsedLeadId = googleLeadIdSchema.safeParse(input.leadId);
  if (!parsedLeadId.success) {
    throw new GoogleAdsApiError(
      "Invalid Google lead submission ID.",
      400,
      "GOOGLE_ADS_INVALID_LEAD_ID"
    );
  }

  const query = `${GOOGLE_ADS_LEAD_FORM_SUBMISSION_FIELDS_SELECT} WHERE lead_form_submission_data.id = '${parsedLeadId.data}' LIMIT 1`;
  const res = await runChildGaqlQuery(
    {
      ...input,
      maxPages: 1,
    },
    query,
    "fetch_google_lead_form_submission_by_id",
    googleLeadFormSubmissionRowSchema,
    fetchFn
  );

  return res.items[0] ?? null;
}

function formatGoogleGaqlDateTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    throw new GoogleAdsApiError(
      "Invalid timestamp for Google Ads GAQL date filter.",
      400,
      "GOOGLE_ADS_INVALID_DATE_FILTER"
    );
  }
  const iso = date.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

/**
 * Queries `lead_form_submission_data` for a child account within a [sinceMs, untilMs] window
 * for periodic reconciliation and missed-webhook backfill.
 */
export async function fetchGoogleLeadFormSubmissionsByDateRange(
  input: GoogleAdsChildQueryInput & {
    sinceMs: number;
    untilMs: number;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<GoogleAdsPaginatedResult<NormalizedGoogleLeadSubmission>> {
  const sinceStr = formatGoogleGaqlDateTime(input.sinceMs);
  const untilStr = formatGoogleGaqlDateTime(input.untilMs);
  if (input.sinceMs > input.untilMs) {
    throw new GoogleAdsApiError(
      "sinceMs must be less than or equal to untilMs for Google lead submission backfill.",
      400,
      "GOOGLE_ADS_INVALID_DATE_FILTER"
    );
  }

  const query = `${GOOGLE_ADS_LEAD_FORM_SUBMISSION_FIELDS_SELECT} WHERE lead_form_submission_data.submission_date_time >= '${sinceStr}' AND lead_form_submission_data.submission_date_time <= '${untilStr}' ORDER BY lead_form_submission_data.submission_date_time ASC`;

  return runChildGaqlQuery(
    {
      ...input,
      maxPages: input.maxPages ?? GOOGLE_RECONCILIATION_MAX_PAGES_PER_ACCOUNT,
    },
    query,
    "fetch_google_lead_form_submissions_by_date_range",
    googleLeadFormSubmissionRowSchema,
    fetchFn
  );
}
