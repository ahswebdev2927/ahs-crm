import crypto from "crypto";

export type MockMetaEndpointBehavior =
  | { kind: "json"; status?: number; body: unknown }
  | { kind: "raw"; status: number; text: string }
  | { kind: "network_error"; message?: string };

export interface RecordedMetaGraphRequest {
  url: string;
  pathname: string;
  method: string;
  hasAccessToken: boolean;
  hasAppSecretProof: boolean;
  appSecretProofValid: boolean;
}

/**
 * Isolated test-only HTTP mock for Meta Graph API Lead Retrieval endpoints.
 * Intercepts globalThis.fetch without modifying production code or adding dependencies.
 */
export class MockMetaGraphApiAdapter {
  private readonly originalFetch: typeof fetch;
  private readonly routes = new Map<string, MockMetaEndpointBehavior[]>();
  private defaultBehavior: MockMetaEndpointBehavior = {
    kind: "json",
    status: 404,
    body: { error: { message: "Mock route not configured", code: 100 } },
  };
  public readonly requests: RecordedMetaGraphRequest[] = [];

  constructor(private readonly expectedAppSecret: string) {
    this.originalFetch = globalThis.fetch;
  }

  public install(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsedUrl = new URL(urlStr);
      const accessToken = parsedUrl.searchParams.get("access_token");
      const appSecretProof = parsedUrl.searchParams.get("appsecret_proof");

      const expectedProof = accessToken
        ? crypto
            .createHmac("sha256", this.expectedAppSecret)
            .update(accessToken, "utf8")
            .digest("hex")
        : null;

      this.requests.push({
        url: urlStr,
        pathname: parsedUrl.pathname,
        method: init?.method ?? "GET",
        hasAccessToken: Boolean(accessToken),
        hasAppSecretProof: Boolean(appSecretProof),
        appSecretProofValid: Boolean(
          accessToken && appSecretProof && expectedProof === appSecretProof
        ),
      });

      const queue = this.routes.get(parsedUrl.pathname);
      const behavior =
        queue && queue.length > 0
          ? queue.length > 1
            ? queue.shift()!
            : queue[0]
          : this.defaultBehavior;

      if (behavior.kind === "network_error") {
        throw new Error(behavior.message ?? "Simulated network timeout");
      }

      if (behavior.kind === "raw") {
        return new Response(behavior.text, {
          status: behavior.status,
          headers: { "Content-Type": "text/plain" },
        });
      }

      return new Response(JSON.stringify(behavior.body), {
        status: behavior.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  }

  public restore(): void {
    globalThis.fetch = this.originalFetch;
  }

  public reset(): void {
    this.routes.clear();
    this.requests.length = 0;
  }

  /**
   * Registers one or more sequential responses for a Graph API path (e.g. `/v27.0/leadgen_1`).
   * The last item in the sequence repeats if called again.
   */
  public mockPath(pathname: string, ...behaviors: MockMetaEndpointBehavior[]): void {
    this.routes.set(pathname, [...behaviors]);
  }
}

import { META_CONFIGURED_SCOPES } from "../../constants/meta.constants";
import {
  MOCK_META_AD_ACCOUNTS,
  MOCK_META_ADS_BY_ADSET,
  MOCK_META_ADSETS_BY_CAMPAIGN,
  MOCK_META_BUSINESSES,
  MOCK_META_CAMPAIGNS_BY_ACCOUNT,
  MOCK_META_LEAD_FORMS_BY_PAGE,
  MOCK_META_PAGES,
  MOCK_META_USER_PROFILE,
} from "./meta-asset-fixtures";
import {
  COMPREHENSIVE_META_LEAD_BY_ID,
  COMPREHENSIVE_META_LEADS,
  SYNTHETIC_META_LEADS,
} from "./meta-lead-fixtures";
import {
  getMetaMockRuntimeState,
  getMetaMockServerCredentials,
} from "./meta-mock-config";

function stripGraphVersion(pathname: string): string {
  return pathname.replace(/^\/v\d+\.\d+(?=\/)/, "");
}

function paginateItems<T>(
  items: readonly T[],
  parsedUrl: URL,
  invalidCursorMode: boolean
): { status: number; body: unknown } {
  const after = parsedUrl.searchParams.get("after");
  if (invalidCursorMode && after) {
    return {
      status: 400,
      body: {
        error: {
          message: "Invalid OAuth/Graph pagination cursor.",
          type: "GraphMethodException",
          code: 100,
        },
      },
    };
  }

  const limitParam = Number(parsedUrl.searchParams.get("limit") ?? "100");
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 100;
  const offset = after && after.startsWith("mock_cursor_") ? Number(after.slice("mock_cursor_".length)) : 0;
  const safeOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0;

  const slice = items.slice(safeOffset, safeOffset + limit);
  const nextOffset = safeOffset + slice.length;
  const hasMore = nextOffset < items.length;

  const nextUrl = new URL(parsedUrl.toString());
  nextUrl.searchParams.set("after", `mock_cursor_${nextOffset}`);

  return {
    status: 200,
    body: {
      data: slice,
      paging: hasMore
        ? {
            cursors: {
              before: `mock_cursor_${safeOffset}`,
              after: `mock_cursor_${nextOffset}`,
            },
            next: nextUrl.toString(),
          }
        : {
            cursors: {
              before: `mock_cursor_${safeOffset}`,
            },
          },
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/**
 * Full-fidelity Mock Meta Graph API Router for development and E2E testing.
 * Supports OAuth, discovery, metadata sync, webhook subscriptions, lead retrieval,
 * cursor pagination, and configurable failure scenarios.
 */
export async function handleMockMetaGraphRequest(
  urlStr: string,
  init?: RequestInit
): Promise<Response> {
  const parsedUrl = new URL(urlStr);
  const path = stripGraphVersion(parsedUrl.pathname);
  const method = (init?.method ?? "GET").toUpperCase();
  const state = getMetaMockRuntimeState();
  const creds = getMetaMockServerCredentials();

  if (state.scenario === "network_timeout") {
    throw new Error("Simulated Graph API network timeout");
  }

  if (state.scenario === "token_expired" && path !== "/oauth/access_token") {
    return jsonResponse(
      {
        error: {
          message: "Error validating access token: Session has expired.",
          type: "OAuthException",
          code: 190,
          error_subcode: 463,
        },
      },
      401
    );
  }

  if (state.scenario === "permission_revoked" && path !== "/oauth/access_token") {
    return jsonResponse(
      {
        error: {
          message: "User has not authorized application.",
          type: "OAuthException",
          code: 190,
          error_subcode: 458,
        },
      },
      403
    );
  }

  if (state.scenario === "rate_limited") {
    return jsonResponse(
      {
        error: {
          message: "(#4) Application request limit reached",
          type: "OAuthException",
          code: 4,
        },
      },
      429,
      {
        "retry-after": "5",
        "x-app-usage": JSON.stringify({
          call_count: 100,
          total_cputime: 100,
          total_time: 100,
          estimated_time_to_regain_access: 1,
        }),
      }
    );
  }

  if (state.scenario === "transient_server_error") {
    if (state.transientFailuresRemaining > 0) {
      state.transientFailuresRemaining -= 1;
      return jsonResponse(
        {
          error: {
            message: "Service temporarily unavailable",
            type: "OAuthException",
            code: 2,
          },
        },
        503
      );
    }
  }

  // OAuth endpoints
  if (path === "/oauth/access_token") {
    return jsonResponse({
      access_token: creds.userAccessToken,
      token_type: "bearer",
      expires_in: 5_184_000,
    });
  }

  if (path === "/debug_token") {
    return jsonResponse({
      data: {
        app_id: creds.appId,
        type: "USER",
        application: "AHS Mock App",
        is_valid: true,
        scopes: [...META_CONFIGURED_SCOPES],
        data_access_expires_at: Math.floor(Date.now() / 1000) + 5_184_000,
      },
    });
  }

  if (path === "/me") {
    return jsonResponse(MOCK_META_USER_PROFILE);
  }

  const isEmpty = state.scenario === "empty_results";
  const isPartial = state.scenario === "partial_results";
  const isInvalidCursor = state.scenario === "invalid_cursor";

  // Discovery endpoints
  if (path === "/me/businesses") {
    const res = paginateItems(isEmpty ? [] : MOCK_META_BUSINESSES, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  const ownedPagesMatch = /^\/([^/]+)\/owned_pages$/.exec(path);
  if (ownedPagesMatch) {
    const pages = isEmpty ? [] : isPartial ? [MOCK_META_PAGES[0]] : MOCK_META_PAGES;
    const res = paginateItems(pages, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  if (path === "/me/accounts") {
    const pages = isEmpty ? [] : isPartial ? [MOCK_META_PAGES[0]] : MOCK_META_PAGES;
    const res = paginateItems(pages, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  if (path === "/me/adaccounts") {
    const accounts = isEmpty
      ? []
      : isPartial
        ? [MOCK_META_AD_ACCOUNTS[0]]
        : MOCK_META_AD_ACCOUNTS;
    const res = paginateItems(accounts, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  // Metadata sync endpoints
  const formsMatch = /^\/([^/]+)\/leadgen_forms$/.exec(path);
  if (formsMatch) {
    const forms = isEmpty ? [] : (MOCK_META_LEAD_FORMS_BY_PAGE[formsMatch[1]] ?? []);
    const res = paginateItems(forms, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  const campaignsMatch = /^\/([^/]+)\/campaigns$/.exec(path);
  if (campaignsMatch) {
    const campaigns = isEmpty ? [] : (MOCK_META_CAMPAIGNS_BY_ACCOUNT[campaignsMatch[1]] ?? []);
    const res = paginateItems(campaigns, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  const adsetsMatch = /^\/([^/]+)\/adsets$/.exec(path);
  if (adsetsMatch) {
    const id = adsetsMatch[1];
    let adsets = MOCK_META_ADSETS_BY_CAMPAIGN[id];
    if (!adsets && MOCK_META_CAMPAIGNS_BY_ACCOUNT[id]) {
      adsets = MOCK_META_CAMPAIGNS_BY_ACCOUNT[id].flatMap(
        (camp) => MOCK_META_ADSETS_BY_CAMPAIGN[camp.id] ?? []
      );
    }
    const res = paginateItems(isEmpty ? [] : (adsets ?? []), parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  const adsMatch = /^\/([^/]+)\/ads$/.exec(path);
  if (adsMatch) {
    const id = adsMatch[1];
    let ads = MOCK_META_ADS_BY_ADSET[id];
    if (!ads && MOCK_META_CAMPAIGNS_BY_ACCOUNT[id]) {
      const adsets = MOCK_META_CAMPAIGNS_BY_ACCOUNT[id].flatMap(
        (camp) => MOCK_META_ADSETS_BY_CAMPAIGN[camp.id] ?? []
      );
      ads = adsets.flatMap((adset) => MOCK_META_ADS_BY_ADSET[adset.id] ?? []);
    }
    const res = paginateItems(isEmpty ? [] : (ads ?? []), parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  // Webhook subscription endpoints
  const subMatch = /^\/([^/]+)\/subscribed_apps$/.exec(path);
  if (subMatch) {
    const pageId = subMatch[1];
    if (method === "POST") {
      state.subscribedPageIds.add(pageId);
      return jsonResponse({ success: true });
    }
    if (method === "DELETE") {
      state.subscribedPageIds.delete(pageId);
      return jsonResponse({ success: true });
    }
    return jsonResponse({
      data: state.subscribedPageIds.has(pageId)
        ? [{ id: creds.appId, name: "AHS Mock App", subscribed_fields: ["leadgen"] }]
        : [],
    });
  }

  // Form leads endpoint (GET /{form_id}/leads)
  const formLeadsMatch = /^\/([^/]+)\/leads$/.exec(path);
  if (formLeadsMatch) {
    const formId = formLeadsMatch[1];
    const untilSec = Number(parsedUrl.searchParams.get("until") ?? "0");
    let matching = isEmpty
      ? []
      : COMPREHENSIVE_META_LEADS.filter((lead) => lead.form_id === formId);
    if (Number.isFinite(untilSec) && untilSec > 0) {
      matching = matching.filter((lead) => {
        const ts = Math.floor(Date.parse(lead.created_time) / 1000);
        return ts <= untilSec;
      });
    }
    const res = paginateItems(matching, parsedUrl, isInvalidCursor);
    return jsonResponse(res.body, res.status);
  }

  // Individual lead lookup (GET /{leadgen_id})
  const leadId = path.replace(/^\//, "");
  if (leadId && !leadId.includes("/")) {
    const fromComprehensive = COMPREHENSIVE_META_LEAD_BY_ID[leadId];
    if (fromComprehensive) {
      return jsonResponse(fromComprehensive);
    }
    const legacyMatch = Object.values(SYNTHETIC_META_LEADS).find(
      (item) => "id" in item && item.id === leadId
    );
    if (legacyMatch) {
      return jsonResponse(legacyMatch);
    }
  }

  return jsonResponse(
    {
      error: {
        message: `Mock Graph API route not found for ${path}`,
        type: "GraphMethodException",
        code: 100,
      },
    },
    404
  );
}
