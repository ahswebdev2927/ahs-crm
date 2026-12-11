import crypto from "crypto";
import { NextRequest } from "next/server";
import { POST as metaWebhookPost } from "@/app/api/webhooks/meta/route";
import { COMPREHENSIVE_META_LEAD_BY_ID } from "./meta-lead-fixtures";
import { getMetaMockServerCredentials } from "./meta-mock-config";

export interface BuildMockLeadgenWebhookInput {
  leadgenId: string;
  pageId?: string;
  formId?: string;
  adId?: string;
  createdTime?: number;
  eventTime?: number;
}

/**
 * Builds a realistic Meta `leadgen` webhook payload matching Meta's Graph Webhook schema.
 */
export function buildMockLeadgenWebhookPayload(input: BuildMockLeadgenWebhookInput) {
  const fixture = COMPREHENSIVE_META_LEAD_BY_ID[input.leadgenId];
  const createdTime =
    input.createdTime ??
    (fixture?.created_time
      ? Math.floor(Date.parse(fixture.created_time) / 1000)
      : Math.floor(Date.now() / 1000));
  const pageId = input.pageId ?? (fixture?.form_id === "form_ahs_mock_03" ? "page_ahs_mock_02" : "page_ahs_mock_01");
  const formId = input.formId ?? fixture?.form_id ?? "form_ahs_mock_01";
  const adId = input.adId ?? ("ad_id" in (fixture ?? {}) ? (fixture as { ad_id?: string }).ad_id : undefined) ?? "ad_ahs_mock_01";

  return {
    object: "page" as const,
    entry: [
      {
        id: pageId,
        time: input.eventTime ?? createdTime,
        changes: [
          {
            field: "leadgen" as const,
            value: {
              leadgen_id: input.leadgenId,
              page_id: pageId,
              form_id: formId,
              ad_id: adId,
              created_time: createdTime,
            },
          },
        ],
      },
    ],
  };
}

/**
 * Generates an `X-Hub-Signature-256` HMAC-SHA256 header over the raw request body.
 */
export function signMockWebhookPayload(rawBody: string, appSecret: string): string {
  const digest = crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return `sha256=${digest}`;
}

export interface DispatchMockWebhookOptions {
  payload?: unknown;
  leadgenId?: string;
  pageId?: string;
  formId?: string;
  adId?: string;
  rawBodyOverride?: string;
  signatureOverride?: string | null;
  appSecretOverride?: string;
  remoteIp?: string;
}

/**
 * Submits a synthetic webhook event through the ACTUAL `POST /api/webhooks/meta` Route Handler.
 * Never bypasses signature verification or rate limiting.
 */
export async function dispatchMockWebhookToHandler(
  options: DispatchMockWebhookOptions
): Promise<{ status: number; body: unknown; rawBody: string }> {
  const creds = getMetaMockServerCredentials();
  const appSecret = options.appSecretOverride ?? creds.appSecret;

  const payload =
    options.payload ??
    buildMockLeadgenWebhookPayload({
      leadgenId: options.leadgenId ?? "leadgen_mock_01_complete",
      pageId: options.pageId,
      formId: options.formId,
      adId: options.adId,
    });

  const rawBody = options.rawBodyOverride ?? JSON.stringify(payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": options.remoteIp ?? "127.0.0.1",
  };

  if (options.signatureOverride !== null) {
    headers["x-hub-signature-256"] =
      options.signatureOverride ?? signMockWebhookPayload(rawBody, appSecret);
  }

  const request = new NextRequest("http://localhost:3000/api/webhooks/meta", {
    method: "POST",
    headers,
    body: rawBody,
  });

  const response = await metaWebhookPost(request, { params: Promise.resolve({}) });
  const parsedBody = await response.json().catch(() => null);

  return {
    status: response.status,
    body: parsedBody,
    rawBody,
  };
}
