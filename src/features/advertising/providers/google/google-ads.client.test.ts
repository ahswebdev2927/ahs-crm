import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  discoverMccCustomerClients,
  fetchGoogleAdGroups,
  fetchGoogleAds,
  fetchGoogleCampaignLeadFormLinks,
  fetchGoogleCampaigns,
  fetchGoogleCustomerLeadFormLinks,
  fetchGoogleLeadFormAssets,
  fetchGoogleLeadFormSubmissionById,
  GoogleAdsApiError,
  listAccessibleGoogleCustomers,
  probeGoogleChildCustomer,
} from "./google-ads.client";

describe("Phase 3.3 — Google Ads REST v26 Client", () => {
  it("calls listAccessibleCustomers without login-customer-id and omits developer-token when unset", async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedUrl = "";

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          resourceNames: ["customers/1234567890", "customers/1112223334"],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const result = await listAccessibleGoogleCustomers(
      { accessToken: "ya29.token" },
      mockFetch
    );

    assert.equal(
      capturedUrl,
      "https://googleads.googleapis.com/v26/customers:listAccessibleCustomers"
    );
    assert.equal(capturedHeaders.Authorization, "Bearer ya29.token");
    assert.equal(capturedHeaders["login-customer-id"], undefined);
    assert.equal(capturedHeaders["developer-token"], undefined);
    assert.deepEqual(result.customerIds, ["1234567890", "1112223334"]);
  });

  it("paginates discoverMccCustomerClients via nextPageToken and flags truncation", async () => {
    let callCount = 0;
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { pageToken?: string };
      if (!body.pageToken) {
        return new Response(
          JSON.stringify({
            results: [
              {
                customerClient: {
                  clientCustomer: "customers/1234567890",
                  id: "1234567890",
                  descriptiveName: "AHS Test MCC",
                  level: 0,
                  manager: true,
                  status: "ENABLED",
                },
              },
            ],
            nextPageToken: "page-2",
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              customerClient: {
                clientCustomer: "customers/1112223334",
                id: "1112223334",
                descriptiveName: "Child Ad Account",
                level: 1,
                manager: false,
                status: "ENABLED",
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const result = await discoverMccCustomerClients(
      { accessToken: "ya29.token", mccCustomerId: "1234567890" },
      mockFetch
    );
    assert.equal(callCount, 2);
    assert.equal(result.truncated, false);
    assert.equal(result.items.length, 2);

    // Truncated when maxPages exhausted with remaining nextPageToken
    const alwaysMoreFetch = (async () => {
      return new Response(
        JSON.stringify({
          results: [
            {
              customerClient: {
                clientCustomer: "customers/1234567890",
                id: "1234567890",
                descriptiveName: "MCC",
                level: 0,
                manager: true,
                status: "ENABLED",
              },
            },
          ],
          nextPageToken: "infinite",
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const { searchGoogleAdsGaqlPaginated } = await import("./google-ads.client");
    const { googleCustomerClientSearchRowSchema } = await import(
      "../../schemas/google-discovery.schema"
    );
    const truncatedRes = await searchGoogleAdsGaqlPaginated(
      {
        accessToken: "ya29.token",
        customerId: "1234567890",
        loginCustomerId: "1234567890",
        query: "SELECT customer_client.id FROM customer_client",
        operation: "test_truncation",
        maxPages: 2,
      },
      googleCustomerClientSearchRowSchema,
      alwaysMoreFetch
    );
    assert.equal(truncatedRes.truncated, true);
    assert.equal(truncatedRes.pagesFetched, 2);
  });

  it("classifies UNAUTHENTICATED, access-level, permission denied, rate limit, and probe errors", async () => {
    const unauthFetch = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 401, status: "UNAUTHENTICATED", message: "Invalid credentials" },
        }),
        { status: 401 }
      )) as typeof fetch;

    await assert.rejects(
      () => listAccessibleGoogleCustomers({ accessToken: "bad" }, unauthFetch),
      (err: unknown) =>
        err instanceof GoogleAdsApiError &&
        err.isUnauthenticated &&
        err.errorCode === "GOOGLE_ADS_UNAUTHENTICATED"
    );

    const testAccessFetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "This project is only approved for use with test accounts.",
            details: [
              {
                errors: [
                  {
                    errorCode: {
                      authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
                    },
                  },
                ],
              },
            ],
          },
        }),
        { status: 403 }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        probeGoogleChildCustomer(
          {
            accessToken: "ya29.ok",
            mccCustomerId: "1234567890",
            childCustomerId: "1112223334",
          },
          testAccessFetch
        ),
      (err: unknown) =>
        err instanceof GoogleAdsApiError &&
        err.isAccessLevelError &&
        err.errorCode === "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED"
    );

    const rateLimitFetch = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" },
        }),
        { status: 429, headers: { "retry-after": "30" } }
      )) as typeof fetch;

    await assert.rejects(
      () => listAccessibleGoogleCustomers({ accessToken: "ya29.ok" }, rateLimitFetch),
      (err: unknown) =>
        err instanceof GoogleAdsApiError &&
        err.isRateLimited &&
        err.retryAfterMs === 30_000
    );
  });

  it("fetches campaigns, ad groups, ads, lead form assets, and links with login-customer-id", async () => {
    const capturedRequests: Array<{
      url: string;
      headers: Record<string, string>;
      body: { query?: string; pageToken?: string; pageSize?: number };
    }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        query?: string;
        pageToken?: string;
        pageSize?: number;
      };
      capturedRequests.push({ url, headers, body });
      const q = body.query ?? "";

      if (q.includes("FROM campaign ")) {
        if (!body.pageToken) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  campaign: {
                    id: "1001",
                    resourceName: "customers/1112223334/campaigns/1001",
                    name: "Search Campaign",
                    status: "ENABLED",
                  },
                  campaignBudget: {
                    id: "2001",
                    amountMicros: "100000000",
                    period: "DAILY",
                  },
                },
              ],
              nextPageToken: "camp-p2",
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                campaign: {
                  id: "1002",
                  resourceName: "customers/1112223334/campaigns/1002",
                  name: "PMax Campaign",
                  status: "PAUSED",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (q.includes("FROM ad_group ")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                adGroup: {
                  id: "3001",
                  resourceName: "customers/1112223334/adGroups/3001",
                  name: "HVAC Group",
                  status: "ENABLED",
                  type: "SEARCH_STANDARD",
                },
                campaign: { id: "1001" },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (q.includes("FROM ad_group_ad ")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                adGroupAd: {
                  resourceName: "customers/1112223334/adGroupAds/3001~4001",
                  status: "ENABLED",
                  ad: {
                    id: "4001",
                    type: "RESPONSIVE_SEARCH_AD",
                    responsiveSearchAd: {
                      headlines: [{ text: "Commercial HVAC Quote" }],
                    },
                  },
                },
                adGroup: { id: "3001" },
                campaign: { id: "1001" },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (q.includes("FROM asset ")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                asset: {
                  id: "5001",
                  resourceName: "customers/1112223334/assets/5001",
                  name: "Main Lead Form",
                  leadFormAsset: {
                    businessName: "AHS",
                    headline: "Get Quote",
                    deliveryMethods: [
                      {
                        webhook: {
                          advertiserWebhookUrl: "https://crm.ahs.example/webhook",
                          googleSecret: "do-not-leak",
                        },
                      },
                    ],
                  },
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (q.includes("FROM campaign_asset ")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                campaignAsset: {
                  resourceName: "customers/1112223334/campaignAssets/1001~5001~LEAD_FORM",
                  campaign: "customers/1112223334/campaigns/1001",
                  asset: "customers/1112223334/assets/5001",
                  status: "ENABLED",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          results: [
            {
              customerAsset: {
                resourceName: "customers/1112223334/customerAssets/5001~LEAD_FORM",
                asset: "customers/1112223334/assets/5001",
                status: "ENABLED",
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const baseInput = {
      accessToken: "ya29.sync",
      mccCustomerId: "123-456-7890",
      childCustomerId: "111-222-3334",
    };

    const campaigns = await fetchGoogleCampaigns(baseInput, mockFetch);
    const adGroups = await fetchGoogleAdGroups(baseInput, mockFetch);
    const ads = await fetchGoogleAds(baseInput, mockFetch);
    const assets = await fetchGoogleLeadFormAssets(baseInput, mockFetch);
    const campaignLinks = await fetchGoogleCampaignLeadFormLinks(baseInput, mockFetch);
    const customerLinks = await fetchGoogleCustomerLeadFormLinks(baseInput, mockFetch);

    assert.equal(campaigns.items.length, 2);
    assert.equal(campaigns.truncated, false);
    assert.equal(campaigns.pagesFetched, 2);
    assert.equal(adGroups.items[0].id, "3001");
    assert.equal(ads.items[0].name, "Commercial HVAC Quote");
    assert.equal(assets.items[0].id, "5001");
    assert.equal(JSON.stringify(assets.items).includes("do-not-leak"), false);
    assert.equal(campaignLinks.items[0].campaignId, "1001");
    assert.equal(customerLinks.items[0].assetId, "5001");

    for (const req of capturedRequests) {
      assert.equal(
        req.url,
        "https://googleads.googleapis.com/v26/customers/1112223334/googleAds:search"
      );
      assert.equal(req.headers["login-customer-id"], "1234567890");
      assert.equal(req.headers["developer-token"], undefined);
    }

    // Truncated when maxPages exhausted
    const truncatedRes = await fetchGoogleCampaigns(
      { ...baseInput, maxPages: 1 },
      mockFetch
    );
    assert.equal(truncatedRes.truncated, true);
    assert.equal(truncatedRes.pagesFetched, 1);
  });

  it("fetchGoogleLeadFormSubmissionById retrieves lead_form_submission_data and rejects unsafe leadIds", async () => {
    let capturedBody = "";
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          results: [
            {
              leadFormSubmissionData: {
                resourceName: "customers/1112223334/leadFormSubmissionData/lead-501",
                id: "lead-501",
                asset: "customers/1112223334/assets/5001",
                campaign: "customers/1112223334/campaigns/1001",
                adGroup: "customers/1112223334/adGroups/3001",
                adGroupAd: "customers/1112223334/adGroupAds/3001~4001",
                gclid: "gclid-xyz",
                submissionDateTime: "2026-12-16 09:30:00",
                leadFormSubmissionFields: [
                  { fieldType: "FULL_NAME", fieldValue: "Ananya Rao" },
                  { fieldType: "PHONE_NUMBER", fieldValue: "+91 9876543210" },
                ],
                customLeadFormSubmissionFields: [
                  { questionText: "Capacity", fieldValue: "50 TR" },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const submission = await fetchGoogleLeadFormSubmissionById(
      {
        accessToken: "ya29.lead",
        mccCustomerId: "1234567890",
        childCustomerId: "1112223334",
        leadId: "lead-501",
      },
      mockFetch
    );

    assert.ok(capturedBody.includes("WHERE lead_form_submission_data.id = 'lead-501' LIMIT 1"));
    assert.ok(submission);
    assert.equal(submission.id, "lead-501");
    assert.equal(submission.formId, "5001");
    assert.equal(submission.campaignId, "1001");
    assert.equal(submission.adGroupId, "3001");
    assert.equal(submission.adId, "4001");
    assert.equal(submission.fields[0].fieldValue, "Ananya Rao");

    const emptyFetch = (async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    const missing = await fetchGoogleLeadFormSubmissionById(
      {
        accessToken: "ya29.lead",
        mccCustomerId: "1234567890",
        childCustomerId: "1112223334",
        leadId: "lead-404",
      },
      emptyFetch
    );
    assert.equal(missing, null);

    await assert.rejects(
      () =>
        fetchGoogleLeadFormSubmissionById(
          {
            accessToken: "ya29.lead",
            mccCustomerId: "1234567890",
            childCustomerId: "1112223334",
            leadId: "bad' OR '1'='1",
          },
          mockFetch
        ),
      (err: unknown) =>
        err instanceof GoogleAdsApiError && err.errorCode === "GOOGLE_ADS_INVALID_LEAD_ID"
    );
  });
});
