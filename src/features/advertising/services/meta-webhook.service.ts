import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecret } from "../utils/encryption";
import {
  META_DEFAULT_GRAPH_API_VERSION,
  META_WEBHOOK_SUBSCRIBED_FIELDS,
} from "../constants/meta.constants";
import {
  buildAppSecretProof,
  buildMetaGraphUrl,
  fetchMetaGraphJson,
  mutateMetaGraphJson,
} from "../providers/meta/meta-graph.client";
import {
  getMetaMockServerCredentials,
  isMetaMockModeEnabled,
} from "./__mocks__/meta-mock-config";
import type { MetaPageWebhookSubscription } from "../schemas/meta-discovery.schema";
import {
  metaOwnershipScopeSchema,
  type MetaOwnershipScope,
} from "../schemas/meta-oauth.schema";
import {
  metaGraphSubscribedAppMutationSchema,
  metaGraphSubscribedAppsListSchema,
  metaPageSubscriptionActionSchema,
  metaWebhookEnvSchema,
  metaWebhookLeadgenValueSchema,
  metaWebhookPayloadSchema,
  metaWebhookVerifyQuerySchema,
  type MetaPageSubscriptionActionInput,
  type MetaWebhookEnvConfig,
} from "../schemas/meta-webhook.schema";
import { markMetaConnectionStatus } from "../repositories/meta-connection.repository";
import {
  findConnectedMetaPageSubscriptions,
  findMetaPagesByExternalIds,
  findScopedMetaPageByExternalId,
  getMetaWebhookStatusSummary,
  parseMetaAssetMetadataSafe,
  persistIgnoredWebhookEvent,
  persistLeadgenWebhookAndEnqueueJob,
  updateMetaPageWebhookSubscriptionMetadata,
  type MetaPageSubscriptionStatusItem,
  type MetaWebhookActivitySummary,
  type MetaWebhookPageLookupRecord,
} from "../repositories/meta-webhook.repository";

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Checks whether core Meta webhook environment variables are configured.
 */
export function isMetaWebhookConfigured(): boolean {
  if (isMetaMockModeEnabled()) {
    return true;
  }
  return Boolean(
    process.env.META_APP_SECRET?.trim() &&
      process.env.META_WEBHOOK_VERIFY_TOKEN?.trim()
  );
}

/**
 * Loads webhook-specific Meta configuration without requiring OAuth-only env variables.
 */
export function getMetaWebhookEnvConfig(options?: {
  requireVerifyToken?: boolean;
  requireAppId?: boolean;
}): MetaWebhookEnvConfig {
  const mockCreds = isMetaMockModeEnabled() ? getMetaMockServerCredentials() : null;
  const parsed = metaWebhookEnvSchema.safeParse({
    META_APP_ID: process.env.META_APP_ID ?? mockCreds?.appId,
    META_APP_SECRET: process.env.META_APP_SECRET ?? mockCreds?.appSecret,
    META_WEBHOOK_VERIFY_TOKEN:
      process.env.META_WEBHOOK_VERIFY_TOKEN ?? mockCreds?.verifyToken,
    META_GRAPH_API_VERSION:
      process.env.META_GRAPH_API_VERSION?.trim() ||
      mockCreds?.graphApiVersion ||
      META_DEFAULT_GRAPH_API_VERSION,
  });

  if (!parsed.success) {
    const missingAppSecret = parsed.error.issues.some(
      (issue) => issue.path[0] === "META_APP_SECRET"
    );
    logger.error(
      {
        event: missingAppSecret
          ? "META_WEBHOOK_SECRET_CONFIG_MISSING"
          : "META_WEBHOOK_CONFIG_INVALID",
        field: parsed.error.issues[0]?.path.join("."),
      },
      missingAppSecret
        ? "META_APP_SECRET is missing or empty for Meta webhook verification"
        : "Meta webhook environment configuration is invalid or incomplete"
    );
    throw new AppError(
      "Meta webhook integration is not configured on the server.",
      500,
      "META_WEBHOOK_CONFIG_ERROR"
    );
  }

  if (
    parsed.data.META_WEBHOOK_VERIFY_TOKEN &&
    parsed.data.META_APP_SECRET === parsed.data.META_WEBHOOK_VERIFY_TOKEN
  ) {
    logger.warn(
      { event: "META_WEBHOOK_SECRET_MISCONFIGURED", reason: "app_secret_matches_verify_token" },
      "META_APP_SECRET matches META_WEBHOOK_VERIFY_TOKEN; verify App Secret is set from Meta App Basic Settings"
    );
  } else if (
    parsed.data.META_APP_ID &&
    parsed.data.META_APP_SECRET === parsed.data.META_APP_ID
  ) {
    logger.warn(
      { event: "META_WEBHOOK_SECRET_MISCONFIGURED", reason: "app_secret_matches_app_id" },
      "META_APP_SECRET matches META_APP_ID; verify App Secret is set from Meta App Basic Settings"
    );
  }

  if (options?.requireVerifyToken && !parsed.data.META_WEBHOOK_VERIFY_TOKEN) {
    logger.error(
      { event: "META_WEBHOOK_VERIFY_TOKEN_MISSING" },
      "META_WEBHOOK_VERIFY_TOKEN is not configured"
    );
    throw new AppError(
      "Meta webhook verification token is not configured on the server.",
      500,
      "META_WEBHOOK_CONFIG_ERROR"
    );
  }

  if (options?.requireAppId && !parsed.data.META_APP_ID) {
    logger.error(
      { event: "META_WEBHOOK_APP_ID_MISSING" },
      "META_APP_ID is not configured"
    );
    throw new AppError(
      "Meta App ID is not configured on the server.",
      500,
      "META_WEBHOOK_CONFIG_ERROR"
    );
  }

  return parsed.data;
}

/**
 * Handles GET /api/webhooks/meta handshake verification using timing-safe comparison.
 */
export function verifyMetaWebhookChallenge(searchParams: URLSearchParams): string {
  const config = getMetaWebhookEnvConfig({ requireVerifyToken: true });
  const expectedToken = config.META_WEBHOOK_VERIFY_TOKEN!;

  const parsed = metaWebhookVerifyQuerySchema.safeParse({
    "hub.mode": searchParams.get("hub.mode"),
    "hub.verify_token": searchParams.get("hub.verify_token"),
    "hub.challenge": searchParams.get("hub.challenge"),
  });

  if (!parsed.success) {
    logger.warn(
      { event: "META_WEBHOOK_VERIFY_REJECTED", reason: "invalid_query_params" },
      "Meta webhook verification request rejected due to invalid parameters"
    );
    throw new AppError("Meta webhook verification failed.", 403, "META_WEBHOOK_VERIFY_FAILED");
  }

  if (!timingSafeStringEqual(parsed.data["hub.verify_token"], expectedToken)) {
    logger.warn(
      { event: "META_WEBHOOK_VERIFY_REJECTED", reason: "token_mismatch" },
      "Meta webhook verification request rejected due to token mismatch"
    );
    throw new AppError("Meta webhook verification failed.", 403, "META_WEBHOOK_VERIFY_FAILED");
  }

  logger.info(
    { event: "META_WEBHOOK_VERIFIED" },
    "Meta webhook subscription handshake verified"
  );
  return parsed.data["hub.challenge"];
}

/**
 * Verifies Meta X-Hub-Signature-256 HMAC-SHA256 signature against raw request bytes.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | null
): void {
  const config = getMetaWebhookEnvConfig();

  if (!signatureHeader) {
    logger.warn(
      {
        event: "META_WEBHOOK_SIGNATURE_HEADER_MISSING",
        hasSignatureHeader: false,
        rawBodyBytes: rawBody.byteLength,
      },
      "Rejected Meta webhook request without X-Hub-Signature-256 header"
    );
    throw new AppError(
      "Missing webhook signature.",
      401,
      "META_WEBHOOK_INVALID_SIGNATURE"
    );
  }

  const normalizedHeader = signatureHeader.trim();
  const match = /^sha256=([a-f0-9]{64})$/i.exec(normalizedHeader);
  if (!match) {
    logger.warn(
      {
        event: "META_WEBHOOK_SIGNATURE_FORMAT_INVALID",
        hasSignatureHeader: true,
        hasSha256Prefix: normalizedHeader.toLowerCase().startsWith("sha256="),
        rawBodyBytes: rawBody.byteLength,
      },
      "Rejected Meta webhook request with malformed signature header"
    );
    throw new AppError(
      "Invalid webhook signature format.",
      401,
      "META_WEBHOOK_INVALID_SIGNATURE"
    );
  }

  const providedHex = match[1].toLowerCase();
  const expectedHex = crypto
    .createHmac("sha256", config.META_APP_SECRET)
    .update(rawBody)
    .digest("hex")
    .toLowerCase();

  if (!timingSafeStringEqual(providedHex, expectedHex)) {
    logger.warn(
      {
        event: "META_WEBHOOK_SIGNATURE_MISMATCH",
        hasSignatureHeader: true,
        signatureFormatValid: true,
        rawBodyBytes: rawBody.byteLength,
        appSecretLength: config.META_APP_SECRET.length,
        expectedDigestLength: expectedHex.length,
        providedDigestLength: providedHex.length,
      },
      "Rejected Meta webhook request due to HMAC signature mismatch"
    );
    throw new AppError(
      "Invalid webhook signature.",
      401,
      "META_WEBHOOK_INVALID_SIGNATURE"
    );
  }

  logger.debug(
    {
      event: "META_WEBHOOK_SIGNATURE_VERIFIED",
      hasSignatureHeader: true,
      signatureFormatValid: true,
      rawBodyBytes: rawBody.byteLength,
      appSecretLength: config.META_APP_SECRET.length,
    },
    "Verified Meta webhook HMAC-SHA256 signature"
  );
}

export interface MetaWebhookDeliveryResult {
  accepted: true;
  queued: number;
  promoted: number;
  duplicates: number;
  ignored: number;
}

function selectPreferredPageRecord(
  existing: MetaWebhookPageLookupRecord | undefined,
  candidate: MetaWebhookPageLookupRecord
): MetaWebhookPageLookupRecord {
  if (!existing) return candidate;
  const existingReady =
    existing.connectionStatus === "connected" && existing.status === "connected";
  const candidateReady =
    candidate.connectionStatus === "connected" && candidate.status === "connected";
  if (!existingReady && candidateReady) {
    return candidate;
  }
  return existing;
}

function validatePageEligibilityForLeadgen(
  pageId: string,
  page: MetaWebhookPageLookupRecord | undefined,
  entryId?: string
): { eligible: true; page: MetaWebhookPageLookupRecord } | { eligible: false; reason: string } {
  if (entryId === "0" || pageId === "0") {
    return {
      eligible: false,
      reason:
        entryId === "0"
          ? "Synthetic Meta Dashboard test event (entry_id=0) ignored."
          : "Synthetic Meta Dashboard test event (page_id=0) ignored.",
    };
  }

  if (!page) {
    return {
      eligible: false,
      reason: `Facebook Page ${pageId} is not registered in AHS CRM.`,
    };
  }

  if (page.connectionStatus !== "connected") {
    return {
      eligible: false,
      reason: `Parent Meta connection for Page ${pageId} is ${page.connectionStatus}.`,
    };
  }

  if (page.status !== "connected") {
    return {
      eligible: false,
      reason: `Facebook Page ${pageId} is disconnected in CRM.`,
    };
  }

  if (!page.accessToken) {
    return {
      eligible: false,
      reason: `Facebook Page ${pageId} has no encrypted Page Access Token.`,
    };
  }

  const metadata = parseMetaAssetMetadataSafe(page.metadata);
  if (!metadata?.leadAdsEligible) {
    return {
      eligible: false,
      reason: `Facebook Page ${pageId} is not eligible for Lead Ads retrieval.`,
    };
  }

  return { eligible: true, page };
}

/**
 * Verifies signature, validates payload structure, persists webhook events,
 * and idempotently enqueues Phase 2.6 lead retrieval jobs.
 */
export async function processMetaWebhookDelivery(
  rawBody: Buffer,
  signatureHeader: string | null
): Promise<MetaWebhookDeliveryResult> {
  verifyMetaWebhookSignature(rawBody, signatureHeader);

  let decodedJson: unknown;
  try {
    decodedJson = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new AppError(
      "Malformed JSON in Meta webhook payload.",
      400,
      "META_WEBHOOK_INVALID_PAYLOAD"
    );
  }

  const parsedPayload = metaWebhookPayloadSchema.safeParse(decodedJson);
  if (!parsedPayload.success) {
    throw new AppError(
      "Invalid Meta webhook payload structure.",
      400,
      "META_WEBHOOK_INVALID_PAYLOAD"
    );
  }

  const payload = parsedPayload.data;
  const result: MetaWebhookDeliveryResult = {
    accepted: true,
    queued: 0,
    promoted: 0,
    duplicates: 0,
    ignored: 0,
  };

  if (payload.object !== "page") {
    const reason = `Unsupported Meta webhook object: ${payload.object}.`;
    const ignoredRes = await persistIgnoredWebhookEvent({
      connectionId: null,
      accountId: null,
      eventId: `meta:ignored:${sha256Hex(rawBody).slice(0, 32)}`,
      externalLeadId: null,
      payloadJson: JSON.stringify(payload),
      reason,
    });
    logger.info(
      {
        event: "META_WEBHOOK_EVENT_IGNORED",
        reason,
        object: payload.object,
        inserted: ignoredRes.inserted,
      },
      "Ignored Meta webhook event"
    );
    result.ignored += 1;
    return result;
  }

  const candidatePageIds = new Set<string>();
  for (const entry of payload.entry) {
    candidatePageIds.add(entry.id);
    for (const change of entry.changes) {
      if (change.field === "leadgen") {
        const valParsed = metaWebhookLeadgenValueSchema.safeParse(change.value);
        if (valParsed.success && valParsed.data.page_id) {
          candidatePageIds.add(valParsed.data.page_id);
        }
      }
    }
  }

  const pageRows = await findMetaPagesByExternalIds(Array.from(candidatePageIds));
  const pageMap = new Map<string, MetaWebhookPageLookupRecord>();
  for (const row of pageRows) {
    pageMap.set(
      row.externalAccountId,
      selectPreferredPageRecord(pageMap.get(row.externalAccountId), row)
    );
  }

  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      const envelopeContext = {
        object: payload.object,
        entryId: entry.id,
        entryTime: entry.time ?? null,
        change,
      };
      const envelopeJson = JSON.stringify(envelopeContext);

      if (change.field !== "leadgen") {
        const reason = `Unsupported Meta webhook field: ${change.field}.`;
        const ignoredRes = await persistIgnoredWebhookEvent({
          connectionId: pageMap.get(entry.id)?.connectionId ?? null,
          accountId: pageMap.get(entry.id)?.id ?? null,
          eventId: `meta:ignored:${sha256Hex(envelopeJson).slice(0, 32)}`,
          externalLeadId: null,
          payloadJson: envelopeJson,
          reason,
        });
        logger.info(
          {
            event: "META_WEBHOOK_EVENT_IGNORED",
            reason,
            entryId: entry.id,
            field: change.field,
            inserted: ignoredRes.inserted,
          },
          "Ignored Meta webhook event"
        );
        if (ignoredRes.inserted) {
          result.ignored += 1;
        } else {
          result.duplicates += 1;
        }
        continue;
      }

      const leadgenParsed = metaWebhookLeadgenValueSchema.safeParse(change.value);
      if (!leadgenParsed.success) {
        const reason = "Malformed Meta leadgen change payload.";
        const ignoredRes = await persistIgnoredWebhookEvent({
          connectionId: pageMap.get(entry.id)?.connectionId ?? null,
          accountId: pageMap.get(entry.id)?.id ?? null,
          eventId: `meta:ignored:${sha256Hex(envelopeJson).slice(0, 32)}`,
          externalLeadId: null,
          payloadJson: envelopeJson,
          reason,
        });
        logger.info(
          {
            event: "META_WEBHOOK_EVENT_IGNORED",
            reason,
            entryId: entry.id,
            field: change.field,
            inserted: ignoredRes.inserted,
          },
          "Ignored Meta webhook event"
        );
        if (ignoredRes.inserted) {
          result.ignored += 1;
        } else {
          result.duplicates += 1;
        }
        continue;
      }

      const leadgen = leadgenParsed.data;
      const effectivePageId = leadgen.page_id ?? entry.id;
      const eventId = `meta:leadgen:${leadgen.leadgen_id}`;
      const idempotencyKey = `meta:lead_retrieval:${leadgen.leadgen_id}`;
      const matchedPage = pageMap.get(effectivePageId);

      const eligibility = validatePageEligibilityForLeadgen(effectivePageId, matchedPage, entry.id);
      if (!eligibility.eligible) {
        const ignoredRes = await persistIgnoredWebhookEvent({
          connectionId: matchedPage?.connectionId ?? null,
          accountId: matchedPage?.id ?? null,
          eventId,
          externalLeadId: leadgen.leadgen_id,
          payloadJson: envelopeJson,
          reason: eligibility.reason,
        });
        logger.info(
          {
            event: "META_WEBHOOK_EVENT_IGNORED",
            reason: eligibility.reason,
            entryId: entry.id,
            pageId: effectivePageId,
            hasExternalLeadId: true,
            inserted: ignoredRes.inserted,
          },
          "Ignored Meta webhook event"
        );
        if (ignoredRes.inserted) {
          result.ignored += 1;
        } else {
          result.duplicates += 1;
        }
        continue;
      }

      const jobMetadataJson = JSON.stringify({
        connectionId: eligibility.page.connectionId,
        accountId: eligibility.page.id,
        pageId: effectivePageId,
        leadgenId: leadgen.leadgen_id,
        formId: leadgen.form_id ?? null,
        adId: leadgen.ad_id ?? null,
        adGroupId: leadgen.adgroup_id ?? null,
        createdTime: leadgen.created_time ?? entry.time ?? null,
      });

      const persisted = await persistLeadgenWebhookAndEnqueueJob({
        connectionId: eligibility.page.connectionId,
        accountId: eligibility.page.id,
        eventId,
        idempotencyKey,
        externalLeadId: leadgen.leadgen_id,
        payloadJson: envelopeJson,
        jobMetadataJson,
      });

      if (persisted.outcome === "created") {
        result.queued += 1;
      } else if (persisted.outcome === "promoted") {
        result.promoted += 1;
      } else {
        result.duplicates += 1;
      }
    }
  }

  logger.info(
    {
      event: "META_WEBHOOK_DELIVERY_PROCESSED",
      queued: result.queued,
      promoted: result.promoted,
      duplicates: result.duplicates,
      ignored: result.ignored,
    },
    "Processed Meta webhook delivery"
  );

  return result;
}

async function queryPageSubscribedFieldsOnMeta(input: {
  pageExternalId: string;
  pageToken: string;
  appSecretProof: string;
  appId: string;
  graphApiVersion: string;
}): Promise<{ isSubscribed: boolean; subscribedFields: string[] }> {
  const verifyUrl = buildMetaGraphUrl(
    input.graphApiVersion,
    `/${input.pageExternalId}/subscribed_apps`,
    {
      access_token: input.pageToken,
      appsecret_proof: input.appSecretProof,
    }
  );

  const response = await fetchMetaGraphJson(verifyUrl, metaGraphSubscribedAppsListSchema, {
    allowRetry: true,
    operation: "verify_page_webhook_subscription",
  });

  const matchingApp = (response.data ?? []).find((app) => app.id === input.appId);
  const subscribedFields = matchingApp?.subscribed_fields ?? [];
  const isSubscribed = Boolean(
    matchingApp &&
      META_WEBHOOK_SUBSCRIBED_FIELDS.every((field) => subscribedFields.includes(field))
  );

  return { isSubscribed, subscribedFields };
}

export interface ManagePageSubscriptionResult {
  pageExternalId: string;
  pageName: string;
  subscription: MetaPageWebhookSubscription;
}

/**
 * SuperAdmin-initiated Page webhook subscription management (Subscribe / Unsubscribe / Verify).
 */
export async function manageMetaPageWebhookSubscription(
  userId: string,
  ownershipScope: MetaOwnershipScope,
  rawInput: MetaPageSubscriptionActionInput
): Promise<ManagePageSubscriptionResult> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const input = metaPageSubscriptionActionSchema.parse(rawInput);
  const config = getMetaWebhookEnvConfig({ requireAppId: true });
  const appId = config.META_APP_ID!;

  const page = await findScopedMetaPageByExternalId(scope, input.pageExternalId);
  if (!page) {
    throw new AppError(
      "Facebook Page is not registered under this Meta connection.",
      404,
      "META_ASSET_NOT_FOUND"
    );
  }

  if (page.connectionStatus !== "connected") {
    throw new AppError(
      "Meta Business account is not connected. Reconnect Meta before managing Page subscriptions.",
      400,
      "META_NOT_CONNECTED"
    );
  }

  if (page.status !== "connected") {
    throw new AppError(
      `Facebook Page "${page.name}" is disconnected. Save connected assets before managing webhook subscriptions.`,
      400,
      "META_ASSET_NOT_CONNECTED"
    );
  }

  if (!page.accessToken) {
    throw new AppError(
      `Facebook Page "${page.name}" does not have a stored Page Access Token. Refresh asset discovery and save again.`,
      400,
      "META_PAGE_TOKEN_MISSING"
    );
  }

  const parsedMeta = parseMetaAssetMetadataSafe(page.metadata);
  if (input.action === "subscribe" && !parsedMeta?.leadAdsEligible) {
    throw new AppError(
      `Facebook Page "${page.name}" is not eligible for Lead Ads webhook subscriptions.`,
      400,
      "META_PAGE_NOT_ELIGIBLE"
    );
  }

  let pageToken: string;
  try {
    pageToken = decryptSecret(page.accessToken);
  } catch {
    throw new AppError(
      `Stored Page Access Token for "${page.name}" could not be decrypted. Refresh and save assets again.`,
      500,
      "META_TOKEN_DECRYPT_FAILED"
    );
  }

  const appSecretProof = buildAppSecretProof(pageToken, config.META_APP_SECRET);
  const nowIso = new Date().toISOString();

  try {
    let subscription: MetaPageWebhookSubscription;

    if (input.action === "subscribe") {
      const subscribeUrl = buildMetaGraphUrl(
        config.META_GRAPH_API_VERSION,
        `/${page.externalAccountId}/subscribed_apps`
      );
      const body = new URLSearchParams({
        subscribed_fields: META_WEBHOOK_SUBSCRIBED_FIELDS.join(","),
        access_token: pageToken,
        appsecret_proof: appSecretProof,
      });

      const mutation = await mutateMetaGraphJson(
        subscribeUrl,
        metaGraphSubscribedAppMutationSchema,
        {
          method: "POST",
          operation: "subscribe_page_webhook",
          body,
        }
      );

      const verified = await queryPageSubscribedFieldsOnMeta({
        pageExternalId: page.externalAccountId,
        pageToken,
        appSecretProof,
        appId,
        graphApiVersion: config.META_GRAPH_API_VERSION,
      });

      if (mutation.success && verified.isSubscribed) {
        subscription = {
          status: "subscribed",
          subscribedFields: verified.subscribedFields,
          checkedAt: nowIso,
          errorMessage: null,
        };
      } else {
        subscription = {
          status: "verification_failed",
          subscribedFields: verified.subscribedFields,
          checkedAt: nowIso,
          errorMessage:
            "Meta accepted the subscription request, but verification did not confirm the leadgen field for this App.",
        };
      }
    } else if (input.action === "unsubscribe") {
      const unsubscribeUrl = buildMetaGraphUrl(
        config.META_GRAPH_API_VERSION,
        `/${page.externalAccountId}/subscribed_apps`,
        {
          subscribed_fields: META_WEBHOOK_SUBSCRIBED_FIELDS.join(","),
          access_token: pageToken,
          appsecret_proof: appSecretProof,
        }
      );

      const mutation = await mutateMetaGraphJson(
        unsubscribeUrl,
        metaGraphSubscribedAppMutationSchema,
        {
          method: "DELETE",
          operation: "unsubscribe_page_webhook",
        }
      );

      const verified = await queryPageSubscribedFieldsOnMeta({
        pageExternalId: page.externalAccountId,
        pageToken,
        appSecretProof,
        appId,
        graphApiVersion: config.META_GRAPH_API_VERSION,
      });

      if (mutation.success && !verified.isSubscribed) {
        subscription = {
          status: "not_subscribed",
          subscribedFields: verified.subscribedFields,
          checkedAt: nowIso,
          errorMessage: null,
        };
      } else {
        subscription = {
          status: "verification_failed",
          subscribedFields: verified.subscribedFields,
          checkedAt: nowIso,
          errorMessage:
            "Meta acknowledged unsubscribe, but leadgen subscription still appears active during verification.",
        };
      }
    } else {
      const verified = await queryPageSubscribedFieldsOnMeta({
        pageExternalId: page.externalAccountId,
        pageToken,
        appSecretProof,
        appId,
        graphApiVersion: config.META_GRAPH_API_VERSION,
      });

      subscription = {
        status: verified.isSubscribed ? "subscribed" : "not_subscribed",
        subscribedFields: verified.subscribedFields,
        checkedAt: nowIso,
        errorMessage: null,
      };
    }

    await updateMetaPageWebhookSubscriptionMetadata(page.id, subscription);

    const auditAction =
      input.action === "subscribe"
        ? "advertising:meta_webhook_subscribed"
        : input.action === "unsubscribe"
          ? "advertising:meta_webhook_unsubscribed"
          : "advertising:meta_webhook_verified";

    await recordAuditLog({
      userId,
      action: auditAction,
      entityType: "ad_platform_accounts",
      entityId: page.id,
      newData: {
        pageExternalId: page.externalAccountId,
        pageName: page.name,
        status: subscription.status,
        subscribedFields: subscription.subscribedFields,
      },
    });

    logger.info(
      {
        event: "META_PAGE_WEBHOOK_SUBSCRIPTION_UPDATED",
        action: input.action,
        accountId: page.id,
        pageExternalId: page.externalAccountId,
        status: subscription.status,
      },
      `Updated Meta Page webhook subscription (${input.action})`
    );

    return {
      pageExternalId: page.externalAccountId,
      pageName: page.name,
      subscription,
    };
  } catch (error) {
    const safeErrorMessage =
      error instanceof AppError
        ? error.message
        : "Failed to update Meta Page webhook subscription.";

    await updateMetaPageWebhookSubscriptionMetadata(page.id, {
      status: "error",
      subscribedFields: parsedMeta?.webhookSubscription?.subscribedFields ?? [],
      checkedAt: nowIso,
      errorMessage: safeErrorMessage,
    });

    if (error instanceof AppError && error.errorCode === "META_TOKEN_EXPIRED") {
      await markMetaConnectionStatus({
        connectionId: page.connectionId,
        ownershipScope: scope,
        status: "expired",
        errorMessage: "Meta access token has expired or been revoked. Please reconnect.",
      });
    }

    throw error;
  }
}

export interface MetaWebhookSubscriptionsStatusDto {
  configured: boolean;
  pages: MetaPageSubscriptionStatusItem[];
  summary: MetaWebhookActivitySummary;
}

/**
 * Returns connected Meta Pages subscription states and compact webhook activity metrics.
 */
export async function getMetaWebhookSubscriptionsStatus(
  ownershipScope: MetaOwnershipScope
): Promise<MetaWebhookSubscriptionsStatusDto> {
  const scope = metaOwnershipScopeSchema.parse(ownershipScope);
  const configured = isMetaWebhookConfigured();

  const [pages, summary] = await Promise.all([
    findConnectedMetaPageSubscriptions(scope),
    getMetaWebhookStatusSummary(scope, configured),
  ]);

  return {
    configured,
    pages,
    summary,
  };
}
