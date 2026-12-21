import { GOOGLE_ADS_REQUIRED_SCOPE } from "../../constants/google.constants";
import {
  MOCK_GOOGLE_AD_GROUPS_BY_CUSTOMER,
  MOCK_GOOGLE_ADS_BY_CUSTOMER,
  MOCK_GOOGLE_CAMPAIGN_LEAD_FORM_LINKS_BY_CUSTOMER,
  MOCK_GOOGLE_CAMPAIGNS_BY_CUSTOMER,
  MOCK_GOOGLE_CHILD_ACCOUNTS,
  MOCK_GOOGLE_CUSTOMER_LEAD_FORM_LINKS_BY_CUSTOMER,
  MOCK_GOOGLE_LEAD_FORM_ASSETS_BY_CUSTOMER,
  MOCK_GOOGLE_MCC_ACCOUNT,
} from "./google-account-fixtures";
import {
  COMPREHENSIVE_GOOGLE_LEAD_BY_ID,
  COMPREHENSIVE_GOOGLE_LEADS,
  type MockGoogleLeadFixture,
} from "./google-lead-fixtures";
import {
  getGoogleMockRuntimeState,
  getGoogleMockScenario,
  getGoogleMockServerCredentials,
} from "./google-mock-config";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

function googleAdsErrorResponse(input: {
  httpStatus: number;
  code: number;
  status: string;
  message: string;
  reason?: string;
  headers?: Record<string, string>;
}): Response {
  return jsonResponse(
    {
      error: {
        code: input.code,
        message: input.message,
        status: input.status,
        details: input.reason
          ? [
              {
                "@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
                errors: [
                  {
                    errorCode: {
                      authorizationError: input.reason,
                    },
                    message: input.message,
                  },
                ],
              },
            ]
          : undefined,
      },
    },
    input.httpStatus,
    input.headers
  );
}

function checkScenarioFailure(): Response | null {
  const scenario = getGoogleMockScenario();
  const state = getGoogleMockRuntimeState();

  if (scenario === "network_timeout") {
    const abortErr = new Error("Simulated Google API network timeout");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  if (scenario === "rate_limited") {
    return googleAdsErrorResponse({
      httpStatus: 429,
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Too many requests to Google Ads API. Retry after cooldown.",
      headers: { "retry-after": "60" },
    });
  }

  if (scenario === "token_expired") {
    return googleAdsErrorResponse({
      httpStatus: 401,
      code: 401,
      status: "UNAUTHENTICATED",
      message: "Request had invalid authentication credentials. Expected OAuth 2 access token.",
    });
  }

  if (scenario === "permission_denied") {
    return googleAdsErrorResponse({
      httpStatus: 403,
      code: 403,
      status: "PERMISSION_DENIED",
      message: "User doesn't have permission to access customer.",
      reason: "USER_PERMISSION_DENIED",
    });
  }

  if (scenario === "access_level_test_only") {
    return googleAdsErrorResponse({
      httpStatus: 403,
      code: 403,
      status: "PERMISSION_DENIED",
      message: "The developer token is only approved for test accounts.",
      reason: "DEVELOPER_TOKEN_NOT_APPROVED",
    });
  }

  if (scenario === "transient_server_error") {
    if (state.transientFailuresRemaining > 0) {
      state.transientFailuresRemaining -= 1;
      return googleAdsErrorResponse({
        httpStatus: 503,
        code: 503,
        status: "UNAVAILABLE",
        message: "Google Ads service is temporarily unavailable.",
      });
    }
  }

  return null;
}

function toSubmissionRow(lead: MockGoogleLeadFixture) {
  return {
    leadFormSubmissionData: {
      id: lead.id,
      resourceName: `customers/${lead.customerId}/leadFormSubmissionData/${lead.id}`,
      asset: `customers/${lead.customerId}/assets/${lead.formId}`,
      campaign: `customers/${lead.customerId}/campaigns/${lead.campaignId}`,
      adGroup: `customers/${lead.customerId}/adGroups/${lead.adGroupId}`,
      adGroupAd: `customers/${lead.customerId}/adGroupAds/${lead.adGroupId}~${lead.adId}`,
      gclid: lead.gclid,
      submissionDateTime: lead.submissionDateTime,
      leadFormSubmissionFields: lead.fields,
      customLeadFormSubmissionFields: lead.customFields,
    },
  };
}

function parseBodyJson(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Handles mock Google OAuth 2.0 requests (`token`, `tokeninfo`, `revoke`).
 */
export async function handleMockGoogleOAuthRequest(
  url: string,
  init?: RequestInit
): Promise<Response> {
  const scenario = getGoogleMockScenario();
  const state = getGoogleMockRuntimeState();
  const creds = getGoogleMockServerCredentials();

  if (scenario === "network_timeout") {
    const abortErr = new Error("Simulated Google OAuth network timeout");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  if (scenario === "transient_server_error" && state.transientFailuresRemaining > 0) {
    state.transientFailuresRemaining -= 1;
    return jsonResponse(
      { error: "temporarily_unavailable", error_description: "Google OAuth temporarily unavailable" },
      503
    );
  }

  const parsedUrl = new URL(url);

  if (parsedUrl.pathname.endsWith("/token")) {
    if (scenario === "token_expired") {
      return jsonResponse(
        { error: "invalid_grant", error_description: "Token has been expired or revoked." },
        400
      );
    }

    return jsonResponse({
      access_token: creds.accessToken,
      refresh_token: creds.refreshToken,
      expires_in: 3600,
      token_type: "Bearer",
      scope: `${GOOGLE_ADS_REQUIRED_SCOPE} openid email https://www.googleapis.com/auth/userinfo.email`,
    });
  }

  if (parsedUrl.pathname.endsWith("/tokeninfo")) {
    if (scenario === "token_expired") {
      return jsonResponse({ error: "invalid_token", error_description: "Invalid Value" }, 400);
    }
    return jsonResponse({
      email: creds.googleUserEmail,
      email_verified: "true",
      scope: `${GOOGLE_ADS_REQUIRED_SCOPE} openid email https://www.googleapis.com/auth/userinfo.email`,
      expires_in: "3599",
    });
  }

  if (parsedUrl.pathname.endsWith("/revoke")) {
    return jsonResponse({}, 200);
  }

  return jsonResponse({ error: "not_found" }, 404);
}

/**
 * Handles mock Google Ads REST API requests (`listAccessibleCustomers`, `googleAds:search`, `googleAds:searchStream`).
 */
export async function handleMockGoogleAdsRequest(
  url: string,
  init?: RequestInit
): Promise<Response> {
  const scenario = getGoogleMockScenario();
  const parsedUrl = new URL(url);

  const failure = checkScenarioFailure();
  if (failure) {
    return failure;
  }

  if (parsedUrl.pathname.endsWith("/customers:listAccessibleCustomers")) {
    if (scenario === "empty_results") {
      return jsonResponse({ resourceNames: [] });
    }
    return jsonResponse({
      resourceNames: [
        MOCK_GOOGLE_MCC_ACCOUNT.resourceName,
        ...MOCK_GOOGLE_CHILD_ACCOUNTS.filter((a) => a.accessible).map((a) => `customers/${a.id}`),
      ],
    });
  }

  const searchMatch = parsedUrl.pathname.match(/\/customers\/(\d+)\/googleAds:(search|searchStream)$/);
  if (!searchMatch) {
    return googleAdsErrorResponse({
      httpStatus: 404,
      code: 404,
      status: "NOT_FOUND",
      message: `Unrecognized mock Google Ads path: ${parsedUrl.pathname}`,
    });
  }

  const customerId = searchMatch[1];
  const isStream = searchMatch[2] === "searchStream";
  const body = parseBodyJson(init);
  const query = typeof body.query === "string" ? body.query : "";
  const pageToken = typeof body.pageToken === "string" ? body.pageToken : undefined;

  if (!isStream && body.pageSize !== undefined) {
    return googleAdsErrorResponse({
      httpStatus: 400,
      code: 400,
      status: "INVALID_ARGUMENT",
      message: "pageSize is not supported on googleAds:search in Google Ads API v26.",
      reason: "PAGE_SIZE_NOT_SUPPORTED",
    });
  }

  if (scenario === "invalid_page_token" || pageToken === "invalid_mock_page_token") {
    return googleAdsErrorResponse({
      httpStatus: 400,
      code: 400,
      status: "INVALID_ARGUMENT",
      message: "Invalid page token supplied.",
    });
  }

  // Suspended / inaccessible child account probe simulation
  const childMeta = MOCK_GOOGLE_CHILD_ACCOUNTS.find((c) => c.id === customerId);
  if (childMeta && !childMeta.accessible) {
    return googleAdsErrorResponse({
      httpStatus: 403,
      code: 403,
      status: "PERMISSION_DENIED",
      message: `Customer ${customerId} is suspended or inaccessible.`,
      reason: "CUSTOMER_NOT_ENABLED",
    });
  }

  let results: unknown[] = [];

  if (scenario === "empty_results") {
    results = [];
  } else if (query.includes("FROM customer_client")) {
    const allClients = [
      {
        customerClient: {
          clientCustomer: MOCK_GOOGLE_MCC_ACCOUNT.resourceName,
          id: MOCK_GOOGLE_MCC_ACCOUNT.id,
          descriptiveName: MOCK_GOOGLE_MCC_ACCOUNT.descriptiveName,
          currencyCode: MOCK_GOOGLE_MCC_ACCOUNT.currencyCode,
          timeZone: MOCK_GOOGLE_MCC_ACCOUNT.timeZone,
          level: 0,
          manager: true,
          status: MOCK_GOOGLE_MCC_ACCOUNT.status,
          testAccount: MOCK_GOOGLE_MCC_ACCOUNT.testAccount,
        },
      },
      ...MOCK_GOOGLE_CHILD_ACCOUNTS.map((c) => ({
        customerClient: {
          clientCustomer: c.clientCustomer,
          id: c.id,
          descriptiveName: c.descriptiveName,
          currencyCode: c.currencyCode,
          timeZone: c.timeZone,
          level: c.level,
          manager: c.manager,
          status: c.status,
          testAccount: c.testAccount,
        },
      })),
    ];
    results = scenario === "partial_results" ? allClients.slice(0, 2) : allClients;
  } else if (query.includes("FROM customer LIMIT")) {
    const account =
      customerId === MOCK_GOOGLE_MCC_ACCOUNT.id
        ? MOCK_GOOGLE_MCC_ACCOUNT
        : MOCK_GOOGLE_CHILD_ACCOUNTS.find((c) => c.id === customerId);
    if (account) {
      results = [
        {
          customer: {
            id: account.id,
            descriptiveName: account.descriptiveName,
            currencyCode: account.currencyCode,
            timeZone: account.timeZone,
            status: account.status,
            manager: account.manager,
            testAccount: account.testAccount,
          },
        },
      ];
    }
  } else if (query.includes("FROM campaign WHERE")) {
    const campaigns = MOCK_GOOGLE_CAMPAIGNS_BY_CUSTOMER[customerId] ?? [];
    results = scenario === "partial_results" ? campaigns.slice(0, 1) : campaigns;
  } else if (query.includes("FROM ad_group WHERE")) {
    results = MOCK_GOOGLE_AD_GROUPS_BY_CUSTOMER[customerId] ?? [];
  } else if (query.includes("FROM ad_group_ad WHERE")) {
    results = MOCK_GOOGLE_ADS_BY_CUSTOMER[customerId] ?? [];
  } else if (query.includes("FROM asset WHERE")) {
    results = MOCK_GOOGLE_LEAD_FORM_ASSETS_BY_CUSTOMER[customerId] ?? [];
  } else if (query.includes("FROM campaign_asset WHERE")) {
    results = MOCK_GOOGLE_CAMPAIGN_LEAD_FORM_LINKS_BY_CUSTOMER[customerId] ?? [];
  } else if (query.includes("FROM customer_asset WHERE")) {
    results = MOCK_GOOGLE_CUSTOMER_LEAD_FORM_LINKS_BY_CUSTOMER[customerId] ?? [];
  } else if (query.includes("FROM lead_form_submission_data")) {
    const idMatch = query.match(/lead_form_submission_data\.id\s*=\s*'([^']+)'/);
    if (idMatch) {
      const lead = COMPREHENSIVE_GOOGLE_LEAD_BY_ID[idMatch[1]];
      results = lead && lead.customerId === customerId ? [toSubmissionRow(lead)] : [];
    } else {
      const matching = COMPREHENSIVE_GOOGLE_LEADS.filter((l) => l.customerId === customerId);
      results = (scenario === "partial_results" ? matching.slice(0, 1) : matching).map(
        toSubmissionRow
      );
    }
  }

  if (isStream) {
    return jsonResponse([{ results }]);
  }

  return jsonResponse({ results });
}
