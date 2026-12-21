import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import {
  googleWebhookEnvSchema,
  googleWebhookPayloadSchema,
  type GoogleWebhookPayload,
} from "../schemas/google-webhook.schema";
import {
  getGoogleWebhookStatusSummary,
  persistGoogleLeadWebhookAndEnqueueJob,
  persistIgnoredGoogleWebhookEvent,
  resolveGoogleWebhookContext,
  type GoogleWebhookStatusSummary,
} from "../repositories/google-webhook.repository";
import {
  getGoogleMockServerCredentials,
  isGoogleMockModeEnabled,
} from "./__mocks__/google-mock-config";

function sha256Buffer(value: string | Buffer): Buffer {
  return crypto.createHash("sha256").update(value).digest();
}

function sha256Hex(value: string | Buffer): string {
  return sha256Buffer(value).toString("hex");
}

/**
 * Checks whether at least one Google Lead Form webhook secret is configured.
 */
export function isGoogleWebhookConfigured(): boolean {
  return googleWebhookEnvSchema.safeParse(process.env).success || isGoogleMockModeEnabled();
}

/**
 * Loads configured Google Lead Form webhook secrets (supporting comma-separated rotation).
 */
export function getConfiguredGoogleWebhookSecrets(): string[] {
  const parsed = googleWebhookEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    if (isGoogleMockModeEnabled()) {
      return [getGoogleMockServerCredentials().webhookSecret];
    }
    logger.error(
      { event: "GOOGLE_WEBHOOK_CONFIG_ERROR" },
      "GOOGLE_WEBHOOK_SECRETS is missing or empty for Google Lead Form webhook verification"
    );
    throw new AppError(
      "Google webhook integration is not configured on the server.",
      500,
      "GOOGLE_WEBHOOK_CONFIG_ERROR"
    );
  }
  return parsed.data;
}

/**
 * Validates the incoming `google_key` against all configured secrets using constant-time digest comparison.
 */
export function verifyGoogleWebhookKey(
  providedKey: string,
  configuredSecrets: string[]
): void {
  const providedDigest = sha256Buffer(providedKey);
  let matched = false;

  for (const secret of configuredSecrets) {
    const expectedDigest = sha256Buffer(secret);
    if (crypto.timingSafeEqual(providedDigest, expectedDigest)) {
      matched = true;
    }
  }

  if (!matched) {
    logger.warn(
      {
        event: "GOOGLE_WEBHOOK_INVALID_KEY",
        configuredSecretCount: configuredSecrets.length,
      },
      "Rejected Google Lead Form webhook request due to invalid google_key"
    );
    throw new AppError(
      "Invalid Google webhook key.",
      401,
      "GOOGLE_WEBHOOK_INVALID_KEY"
    );
  }
}

function sanitizeGoogleWebhookPayload(
  payload: GoogleWebhookPayload
): Record<string, unknown> {
  return {
    ...payload,
    google_key: "[REDACTED]",
  };
}

export interface GoogleWebhookDeliveryResult {
  accepted: true;
  outcome: "queued" | "promoted" | "duplicate" | "ignored";
  isTest: boolean;
  leadId: string;
  formId: string;
  campaignId: string | null;
}

/**
 * Authenticates, validates, sanitizes, and idempotently persists an inbound Google Lead Form webhook,
 * enqueuing a retrieval job for non-test submissions.
 */
export async function processGoogleWebhookDelivery(
  rawBody: Buffer
): Promise<GoogleWebhookDeliveryResult> {
  const configuredSecrets = getConfiguredGoogleWebhookSecrets();

  let decodedJson: unknown;
  try {
    decodedJson = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new AppError(
      "Malformed JSON in Google webhook payload.",
      400,
      "GOOGLE_WEBHOOK_INVALID_PAYLOAD"
    );
  }

  const parsedPayload = googleWebhookPayloadSchema.safeParse(decodedJson);
  if (!parsedPayload.success) {
    throw new AppError(
      "Invalid Google webhook payload structure.",
      400,
      "GOOGLE_WEBHOOK_INVALID_PAYLOAD"
    );
  }

  const payload = parsedPayload.data;
  verifyGoogleWebhookKey(payload.google_key, configuredSecrets);

  const sanitizedPayloadJson = JSON.stringify(sanitizeGoogleWebhookPayload(payload));
  const context = await resolveGoogleWebhookContext({
    formExternalId: payload.form_id,
    campaignExternalId: payload.campaign_id ?? null,
  });

  if (payload.is_test) {
    const testEventId = `google:test:${payload.lead_id}:${sha256Hex(rawBody).slice(0, 16)}`;
    const reason = "Google Ads test webhook event (is_test=true) ignored.";

    await persistIgnoredGoogleWebhookEvent({
      connectionId: context.connectionId,
      accountId: context.accountId,
      eventId: testEventId,
      externalLeadId: payload.lead_id,
      payloadJson: sanitizedPayloadJson,
      reason,
    });

    logger.info(
      {
        event: "GOOGLE_WEBHOOK_TEST_EVENT_IGNORED",
        formId: payload.form_id,
        campaignId: payload.campaign_id ?? null,
        hasExternalLeadId: true,
      },
      "Ignored Google Ads test lead form webhook event"
    );

    return {
      accepted: true,
      outcome: "ignored",
      isTest: true,
      leadId: payload.lead_id,
      formId: payload.form_id,
      campaignId: payload.campaign_id ?? null,
    };
  }

  const eventId = `google:lead:${payload.lead_id}`;
  const idempotencyKey = `google:lead_retrieval:${payload.lead_id}`;

  const jobMetadataJson = JSON.stringify({
    connectionId: context.connectionId,
    accountId: context.accountId,
    internalFormId: context.internalFormId,
    internalCampaignId: context.internalCampaignId,
    externalLeadId: payload.lead_id,
    formId: payload.form_id,
    campaignId: payload.campaign_id ?? null,
    adGroupId: payload.adgroup_id ?? null,
    creativeId: payload.creative_id ?? null,
    gclId: payload.gcl_id ?? null,
    apiVersion: payload.api_version ?? null,
    userColumnDataCount: payload.user_column_data.length,
    receivedAt: new Date().toISOString(),
  });

  const persisted = await persistGoogleLeadWebhookAndEnqueueJob({
    connectionId: context.connectionId,
    accountId: context.accountId,
    eventId,
    idempotencyKey,
    externalLeadId: payload.lead_id,
    payloadJson: sanitizedPayloadJson,
    jobMetadataJson,
  });

  const outcome = persisted.outcome === "created" ? "queued" : persisted.outcome;

  logger.info(
    {
      event: "GOOGLE_WEBHOOK_DELIVERY_PROCESSED",
      outcome,
      formId: payload.form_id,
      campaignId: payload.campaign_id ?? null,
      matchedAccount: Boolean(context.accountId),
      matchedForm: Boolean(context.internalFormId),
      matchedCampaign: Boolean(context.internalCampaignId),
    },
    "Processed Google Lead Form webhook delivery"
  );

  return {
    accepted: true,
    outcome,
    isTest: false,
    leadId: payload.lead_id,
    formId: payload.form_id,
    campaignId: payload.campaign_id ?? null,
  };
}

export interface GoogleWebhookStatusDto {
  configured: boolean;
  endpointPath: string;
  summary: GoogleWebhookStatusSummary;
}

/**
 * Returns Google Lead Form webhook configuration state and compact event/job metrics.
 */
export async function getGoogleWebhookStatus(): Promise<GoogleWebhookStatusDto> {
  const configured = isGoogleWebhookConfigured();
  const summary = await getGoogleWebhookStatusSummary(configured);

  return {
    configured,
    endpointPath: "/api/webhooks/google",
    summary,
  };
}
