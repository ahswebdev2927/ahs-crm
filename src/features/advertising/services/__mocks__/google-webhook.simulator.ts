import { NextRequest } from "next/server";
import { POST as googleWebhookPost } from "@/app/api/webhooks/google/route";
import { COMPREHENSIVE_GOOGLE_LEAD_BY_ID } from "./google-lead-fixtures";
import { getGoogleMockServerCredentials } from "./google-mock-config";

export interface BuildMockGoogleWebhookInput {
  leadId: string;
  formId?: string;
  campaignId?: string;
  adGroupId?: string;
  adId?: string;
  gclId?: string;
  googleKey?: string;
  isTest?: boolean;
}

/**
 * Builds a realistic Google Ads Lead Form webhook payload matching Google's webhook schema.
 */
export function buildMockGoogleWebhookPayload(input: BuildMockGoogleWebhookInput) {
  const fixture = COMPREHENSIVE_GOOGLE_LEAD_BY_ID[input.leadId];
  const creds = getGoogleMockServerCredentials();

  return {
    lead_id: input.leadId,
    google_key: input.googleKey ?? creds.webhookSecret,
    form_id: input.formId ?? fixture?.formId ?? "7001001",
    campaign_id: input.campaignId ?? fixture?.campaignId ?? "3001001",
    adgroup_id: input.adGroupId ?? fixture?.adGroupId ?? "5001001",
    creative_id: input.adId ?? fixture?.adId ?? "6001001",
    gcl_id: input.gclId ?? fixture?.gclid ?? "Cj0KCQjwmocksDefaultGclid",
    api_version: "1.0",
    is_test: input.isTest ?? fixture?.isTest ?? false,
    user_column_data: fixture?.webhookColumns ?? [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Mock Google Lead" },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919845000001" },
    ],
  };
}

export interface DispatchMockGoogleWebhookOptions {
  payload?: unknown;
  leadId?: string;
  formId?: string;
  campaignId?: string;
  adGroupId?: string;
  adId?: string;
  gclId?: string;
  googleKey?: string;
  isTest?: boolean;
  rawBodyOverride?: string;
  remoteIp?: string;
}

/**
 * Submits a synthetic Google Ads Lead Form webhook event through the ACTUAL
 * `POST /api/webhooks/google` Route Handler without bypassing `google_key` verification or rate limiting.
 */
export async function dispatchMockGoogleWebhookToHandler(
  options: DispatchMockGoogleWebhookOptions
): Promise<{ status: number; body: unknown; rawBody: string }> {
  const payload =
    options.payload ??
    buildMockGoogleWebhookPayload({
      leadId: options.leadId ?? "glead_mock_01_complete",
      formId: options.formId,
      campaignId: options.campaignId,
      adGroupId: options.adGroupId,
      adId: options.adId,
      gclId: options.gclId,
      googleKey: options.googleKey,
      isTest: options.isTest,
    });

  const rawBody = options.rawBodyOverride ?? JSON.stringify(payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": options.remoteIp ?? "127.0.0.1",
  };

  const request = new NextRequest("http://localhost:3000/api/webhooks/google", {
    method: "POST",
    headers,
    body: rawBody,
  });

  const response = await googleWebhookPost(request, { params: Promise.resolve({}) });
  const parsedBody = await response.json().catch(() => null);

  return {
    status: response.status,
    body: parsedBody,
    rawBody,
  };
}
