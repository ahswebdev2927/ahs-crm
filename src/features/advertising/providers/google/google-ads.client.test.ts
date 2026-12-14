import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  discoverMccCustomerClients,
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
});
