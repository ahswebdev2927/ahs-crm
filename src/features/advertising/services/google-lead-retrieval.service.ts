import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  GOOGLE_LEAD_RETRIEVAL_BATCH_LIMIT,
  GOOGLE_LEAD_RETRIEVAL_LEASE_TTL_MS,
} from "../constants/google.constants";
import {
  fetchGoogleLeadFormSubmissionById,
  GoogleAdsApiError,
} from "../providers/google/google-ads.client";
import {
  markGoogleConnectionStatus,
  updateGoogleConnectionMetadataPatch,
} from "../repositories/google-connection.repository";
import {
  claimNextPendingGoogleLeadRetrievalJob,
  findSanitizedGoogleWebhookPayloadByEventId,
  listGoogleIncomingLeads,
  persistRetrievedGoogleLeadAndFinalizeJob,
  renewGoogleLeadRetrievalJobLease,
  resolveGoogleRetrievalTarget,
  resolveLocalGoogleLeadHierarchy,
  scheduleGoogleLeadRetrievalRetryOrFail,
  upsertGoogleIncomingLead,
} from "../repositories/google-lead-retrieval.repository";
import { normalizedLeadSchema } from "../schemas/advertising.schema";
import {
  googleLeadRetrievalJobMetadataSchema,
  type GoogleIncomingLeadsQuery,
} from "../schemas/google-lead.schema";
import {
  googleOwnershipScopeSchema,
  type GoogleOwnershipScope,
} from "../schemas/google-oauth.schema";
import { googleWebhookPayloadSchema } from "../schemas/google-webhook.schema";
import type { NormalizedLead } from "../types";
import {
  runWithGoogleAuthRetry,
  type GoogleOAuthDeps,
} from "./google-oauth.service";
import { normalizeGoogleLeadPayload } from "./lead-normalizer.service";

export interface RetrieveGoogleLeadResult {
  externalLeadId: string;
  rawPayloadJson: string;
  normalizedLead: NormalizedLead;
  retrievalSource: "google_ads_api" | "webhook_fallback";
  connectionId: string | null;
  accountId: string | null;
  internalCampaignId: string | null;
  internalFormId: string | null;
}

export interface ProcessGoogleLeadJobsSummary {
  claimed: number;
  succeeded: number;
  retried: number;
  failed: number;
  lockedOut: boolean;
}

export interface ClassifiedGoogleRetrievalError {
  retryable: boolean;
  errorCode: string;
  message: string;
  isRateLimited: boolean;
  isUnauthenticated: boolean;
  isPermissionDenied: boolean;
  isAccessLevelError: boolean;
  retryAfterMs: number | null;
}

export function classifyGoogleRetrievalError(
  error: unknown
): ClassifiedGoogleRetrievalError {
  if (error instanceof GoogleAdsApiError) {
    const retryable = error.isTransient || error.isRateLimited;
    return {
      retryable,
      errorCode: error.errorCode ?? "GOOGLE_ADS_API_ERROR",
      message: error.message,
      isRateLimited: error.isRateLimited,
      isUnauthenticated: error.isUnauthenticated,
      isPermissionDenied: error.isPermissionDenied,
      isAccessLevelError: error.isAccessLevelError,
      retryAfterMs: error.retryAfterMs ?? null,
    };
  }

  if (error instanceof AppError) {
    const code = error.errorCode ?? "GOOGLE_LEAD_RETRIEVAL_ERROR";
    const isUnauthenticated =
      code === "GOOGLE_CONSENT_REVOKED" ||
      code === "GOOGLE_TOKEN_DECRYPT_FAILED" ||
      code === "GOOGLE_NOT_CONNECTED" ||
      code === "GOOGLE_REFRESH_TOKEN_MISSING";
    const retryable =
      code === "GOOGLE_ADS_TRANSIENT_ERROR" ||
      code === "GOOGLE_ADS_RATE_LIMITED" ||
      code === "GOOGLE_ADS_API_TIMEOUT" ||
      code === "GOOGLE_API_TIMEOUT";

    return {
      retryable,
      errorCode: code,
      message: error.message,
      isRateLimited: code === "GOOGLE_ADS_RATE_LIMITED",
      isUnauthenticated,
      isPermissionDenied: code === "GOOGLE_ADS_PERMISSION_DENIED",
      isAccessLevelError:
        code === "GOOGLE_ADS_ACCESS_LEVEL_ERROR" ||
        code === "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
      retryAfterMs: null,
    };
  }

  return {
    retryable: true,
    errorCode: "GOOGLE_LEAD_RETRIEVAL_UNEXPECTED_ERROR",
    message:
      error instanceof Error
        ? error.message
        : "Unexpected error retrieving Google lead.",
    isRateLimited: false,
    isUnauthenticated: false,
    isPermissionDenied: false,
    isAccessLevelError: false,
    retryAfterMs: null,
  };
}

function resolveOwnershipScope(
  ownershipType: "ahs" | "client",
  customerId: string | null
): GoogleOwnershipScope {
  return googleOwnershipScopeSchema.parse(
    ownershipType === "client"
      ? { ownershipType: "client", customerId }
      : { ownershipType: "ahs", customerId: null }
  );
}

/**
 * Retrieves a Google Lead Form submission via Google Ads API when a mapped child account
 * is available, or falls back to the sanitized `ad_webhook_events` payload ONLY when
 * `accountId` remains unmapped.
 */
export async function retrieveAndNormalizeGoogleLead(
  params: {
    externalLeadId: string;
    accountId?: string | null;
    formExternalId?: string | null;
    campaignExternalId?: string | null;
    adGroupExternalId?: string | null;
    creativeExternalId?: string | null;
    gclId?: string | null;
    webhookEventId?: string | null;
    receivedAt?: string | null;
  },
  deps?: GoogleOAuthDeps
): Promise<RetrieveGoogleLeadResult> {
  const target = await resolveGoogleRetrievalTarget({
    accountId: params.accountId,
    formExternalId: params.formExternalId,
    campaignExternalId: params.campaignExternalId,
  });

  if (target) {
    if (
      target.connectionStatus !== "connected" ||
      !["active", "connected"].includes(target.accountStatus)
    ) {
      throw new AppError(
        "Google Ads account or connection is not active for lead retrieval.",
        409,
        "GOOGLE_ACCOUNT_NOT_CONNECTED"
      );
    }

    const scope = resolveOwnershipScope(target.ownershipType, target.customerId);
    const mccCustomerId = target.mccCustomerId ?? target.externalAccountId;

    const { result: submission } = await runWithGoogleAuthRetry(
      scope,
      target.connectionId,
      (auth) =>
        fetchGoogleLeadFormSubmissionById(
          {
            ...auth,
            mccCustomerId,
            childCustomerId: target.externalAccountId,
            leadId: params.externalLeadId,
          },
          deps?.fetchFn
        ),
      deps
    );

    if (!submission) {
      throw new AppError(
        `Google lead submission ${params.externalLeadId} was not found or exceeded retention.`,
        404,
        "GOOGLE_LEAD_NOT_FOUND"
      );
    }

    const effectiveFormId = submission.formId ?? params.formExternalId ?? null;
    const effectiveCampaignId =
      submission.campaignId ?? params.campaignExternalId ?? null;
    const effectiveAdGroupId =
      submission.adGroupId ?? params.adGroupExternalId ?? null;
    const effectiveAdId =
      submission.adId ?? params.creativeExternalId ?? null;

    const hierarchy = await resolveLocalGoogleLeadHierarchy({
      accountId: target.accountId,
      formExternalId: effectiveFormId,
      campaignExternalId: effectiveCampaignId,
      adGroupExternalId: effectiveAdGroupId,
      adExternalId: effectiveAdId,
    });

    const normalized = normalizeGoogleLeadPayload(
      { kind: "api", submission },
      {
        formId: effectiveFormId,
        formName: hierarchy.formName,
        campaignId: effectiveCampaignId,
        campaignName: hierarchy.campaignName,
        adGroupId: effectiveAdGroupId,
        adGroupName: hierarchy.adGroupName,
        adId: effectiveAdId,
        adName: hierarchy.adName,
        gclId: params.gclId ?? null,
        receivedAt: params.receivedAt ?? null,
      }
    );

    const validated = normalizedLeadSchema.safeParse(normalized);
    if (!validated.success) {
      throw new AppError(
        "Normalized Google lead failed schema validation.",
        422,
        "GOOGLE_LEAD_NORMALIZATION_INVALID"
      );
    }

    return {
      externalLeadId: submission.id,
      rawPayloadJson: JSON.stringify(submission),
      normalizedLead: validated.data as NormalizedLead,
      retrievalSource: "google_ads_api",
      connectionId: target.connectionId,
      accountId: target.accountId,
      internalCampaignId: hierarchy.internalCampaignId,
      internalFormId: hierarchy.internalFormId,
    };
  }

  // Account context is unmapped: fall back to persisted sanitized webhook payload.
  if (!params.webhookEventId) {
    throw new AppError(
      "Google Ads child account is unmapped and no webhook payload is available.",
      422,
      "GOOGLE_ACCOUNT_UNMAPPED"
    );
  }

  const rawWebhookJson = await findSanitizedGoogleWebhookPayloadByEventId(
    params.webhookEventId
  );
  if (!rawWebhookJson) {
    throw new AppError(
      "Sanitized Google webhook payload is missing for unmapped account fallback.",
      422,
      "GOOGLE_WEBHOOK_PAYLOAD_MISSING"
    );
  }

  let parsedWebhookJson: unknown;
  try {
    parsedWebhookJson = JSON.parse(rawWebhookJson);
  } catch {
    throw new AppError(
      "Stored Google webhook payload is malformed JSON.",
      422,
      "GOOGLE_WEBHOOK_PAYLOAD_MISSING"
    );
  }

  const parsedWebhook = googleWebhookPayloadSchema.safeParse(parsedWebhookJson);
  if (!parsedWebhook.success) {
    throw new AppError(
      "Stored Google webhook payload failed validation.",
      422,
      "GOOGLE_WEBHOOK_PAYLOAD_MISSING"
    );
  }

  const payload = parsedWebhook.data;
  const sanitizedPayload = { ...payload, google_key: "[REDACTED]" };

  const hierarchy = await resolveLocalGoogleLeadHierarchy({
    formExternalId: payload.form_id,
    campaignExternalId: payload.campaign_id ?? params.campaignExternalId ?? null,
    adGroupExternalId: payload.adgroup_id ?? params.adGroupExternalId ?? null,
    adExternalId: payload.creative_id ?? params.creativeExternalId ?? null,
  });

  const normalized = normalizeGoogleLeadPayload(
    { kind: "webhook", payload: sanitizedPayload },
    {
      formName: hierarchy.formName,
      campaignName: hierarchy.campaignName,
      adGroupName: hierarchy.adGroupName,
      adName: hierarchy.adName,
      gclId: params.gclId ?? null,
      receivedAt: params.receivedAt ?? null,
    }
  );

  const validated = normalizedLeadSchema.safeParse(normalized);
  if (!validated.success) {
    throw new AppError(
      "Normalized Google fallback lead failed schema validation.",
      422,
      "GOOGLE_LEAD_NORMALIZATION_INVALID"
    );
  }

  return {
    externalLeadId: payload.lead_id,
    rawPayloadJson: JSON.stringify(sanitizedPayload),
    normalizedLead: validated.data as NormalizedLead,
    retrievalSource: "webhook_fallback",
    connectionId: null,
    accountId: null,
    internalCampaignId: hierarchy.internalCampaignId,
    internalFormId: hierarchy.internalFormId,
  };
}

/**
 * Processes pending / due retrying `google_lead_retrieval` jobs in `ad_sync_jobs`.
 * Stages leads in `ad_incoming_leads` (`status = 'pending'`) and enqueues `google_lead_processing`.
 */
export async function processPendingGoogleLeadRetrievalJobs(
  options?: {
    limit?: number;
    triggeredByUserId?: string;
  },
  deps?: GoogleOAuthDeps
): Promise<ProcessGoogleLeadJobsSummary> {
  const limit = Math.max(1, options?.limit ?? GOOGLE_LEAD_RETRIEVAL_BATCH_LIMIT);
  const lockOwnerId = `google-lead-worker:${crypto.randomUUID()}`;
  const summary: ProcessGoogleLeadJobsSummary = {
    claimed: 0,
    succeeded: 0,
    retried: 0,
    failed: 0,
    lockedOut: false,
  };

  const haltedConnectionIds = new Set<string>();

  for (let i = 0; i < limit; i++) {
    const claim = await claimNextPendingGoogleLeadRetrievalJob({
      lockOwnerId,
      leaseTtlMs: GOOGLE_LEAD_RETRIEVAL_LEASE_TTL_MS,
      excludeConnectionIds:
        haltedConnectionIds.size > 0
          ? Array.from(haltedConnectionIds)
          : undefined,
    });

    if (claim.status === "locked") {
      summary.lockedOut = true;
      break;
    }

    if (claim.status === "empty") {
      break;
    }

    summary.claimed += 1;
    const { job } = claim;

    let parsedMeta: ReturnType<
      typeof googleLeadRetrievalJobMetadataSchema.safeParse
    >;
    try {
      const json = job.metadata ? JSON.parse(job.metadata) : null;
      parsedMeta = googleLeadRetrievalJobMetadataSchema.safeParse(json);
    } catch {
      parsedMeta = googleLeadRetrievalJobMetadataSchema.safeParse(null);
    }

    if (!parsedMeta.success) {
      await scheduleGoogleLeadRetrievalRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        webhookEventId: job.webhookEventId,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable: false,
        errorCode: "GOOGLE_JOB_METADATA_INVALID",
        errorMessage: "Invalid google_lead_retrieval job metadata.",
      });
      summary.failed += 1;
      continue;
    }

    const meta = parsedMeta.data;

    try {
      const retrieved = await retrieveAndNormalizeGoogleLead(
        {
          externalLeadId: meta.externalLeadId,
          accountId: meta.accountId ?? null,
          formExternalId: meta.formId ?? null,
          campaignExternalId: meta.campaignId ?? null,
          adGroupExternalId: meta.adGroupId ?? null,
          creativeExternalId: meta.creativeId ?? null,
          gclId: meta.gclId ?? null,
          webhookEventId: job.webhookEventId,
          receivedAt: meta.receivedAt ?? null,
        },
        deps
      );

      await renewGoogleLeadRetrievalJobLease(
        job.id,
        lockOwnerId,
        GOOGLE_LEAD_RETRIEVAL_LEASE_TTL_MS
      );

      const persisted = await persistRetrievedGoogleLeadAndFinalizeJob({
        jobId: job.id,
        lockOwnerId,
        webhookEventId: job.webhookEventId,
        currentMetadata: job.metadata,
        retrievalSource: retrieved.retrievalSource,
        connectionId: retrieved.connectionId ?? meta.connectionId ?? null,
        accountId: retrieved.accountId ?? meta.accountId ?? null,
        campaignId: retrieved.internalCampaignId ?? meta.internalCampaignId ?? null,
        formId: retrieved.internalFormId ?? meta.internalFormId ?? null,
        externalLeadId: retrieved.externalLeadId,
        rawPayloadJson: retrieved.rawPayloadJson,
        normalizedPayload: retrieved.normalizedLead,
      });

      if (persisted.finalized) {
        summary.succeeded += 1;
        logger.info(
          {
            event: "GOOGLE_LEAD_RETRIEVED_STAGED",
            jobId: job.id,
            incomingLeadId: persisted.incomingLeadId,
            retrievalSource: retrieved.retrievalSource,
            hasCampaignId: Boolean(retrieved.internalCampaignId),
            hasFormId: Boolean(retrieved.internalFormId),
          },
          "Retrieved and staged Google lead"
        );
      } else {
        summary.lockedOut = true;
        break;
      }
    } catch (error) {
      const classified = classifyGoogleRetrievalError(error);
      const targetForError = await resolveGoogleRetrievalTarget({
        accountId: meta.accountId ?? null,
        formExternalId: meta.formId ?? null,
        campaignExternalId: meta.campaignId ?? null,
      }).catch(() => null);

      if (targetForError) {
        if (classified.isUnauthenticated) {
          haltedConnectionIds.add(targetForError.connectionId);
          await markGoogleConnectionStatus({
            connectionId: targetForError.connectionId,
            ownershipScope: resolveOwnershipScope(
              targetForError.ownershipType,
              targetForError.customerId
            ),
            status: "error",
            errorMessage: classified.message,
            metadataPatch: {
              lastErrorCode: classified.errorCode,
              requiresReauthorization: true,
              lastAuthFailureAt: Date.now(),
            },
          }).catch(() => {});
        } else if (classified.isRateLimited) {
          haltedConnectionIds.add(targetForError.connectionId);
        }
      }

      const result = await scheduleGoogleLeadRetrievalRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        webhookEventId: job.webhookEventId,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable: classified.retryable,
        errorCode: classified.errorCode,
        errorMessage: classified.message,
        isRateLimited: classified.isRateLimited,
        retryAfterMs: classified.retryAfterMs,
      });

      if (targetForError && classified.isRateLimited) {
        const cooldownMs =
          result.backoffMs > 0
            ? result.backoffMs
            : classified.retryAfterMs && classified.retryAfterMs > 0
              ? classified.retryAfterMs
              : 60_000;
        const rateLimitNow = Date.now();
        await updateGoogleConnectionMetadataPatch({
          connectionId: targetForError.connectionId,
          ownershipScope: resolveOwnershipScope(
            targetForError.ownershipType,
            targetForError.customerId
          ),
          metadataPatch: {
            rateLimitedUntil: rateLimitNow + cooldownMs,
            lastRateLimitAt: rateLimitNow,
          },
        }).catch(() => {});
      }

      if (result.outcome === "retrying") {
        summary.retried += 1;
      } else if (result.outcome === "failed") {
        summary.failed += 1;
      } else {
        summary.lockedOut = true;
        break;
      }

      logger.warn(
        {
          event: "GOOGLE_LEAD_RETRIEVAL_JOB_ERROR",
          jobId: job.id,
          errorCode: classified.errorCode,
          outcome: result.outcome,
          retryCount: result.nextRetryCount,
        },
        "Google lead retrieval job failed or scheduled for retry"
      );
    }
  }

  if (options?.triggeredByUserId && summary.claimed > 0) {
    await recordAuditLog({
      userId: options.triggeredByUserId,
      action: "google_lead_retrieval.process_batch",
      entityType: "ad_sync_jobs",
      entityId: "google_lead_retrieval",
      newData: summary,
    });
  }

  return summary;
}

/**
 * SuperAdmin-triggered single Google lead fetch & idempotent staging in `ad_incoming_leads`.
 */
export async function retrieveAndStageSingleGoogleLead(
  userId: string,
  input: { leadId: string; accountId: string },
  deps?: GoogleOAuthDeps
) {
  const retrieved = await retrieveAndNormalizeGoogleLead(
    {
      externalLeadId: input.leadId,
      accountId: input.accountId,
    },
    deps
  );

  const staged = await upsertGoogleIncomingLead({
    connectionId: retrieved.connectionId,
    accountId: retrieved.accountId,
    campaignId: retrieved.internalCampaignId,
    formId: retrieved.internalFormId,
    externalLeadId: retrieved.externalLeadId,
    rawPayloadJson: retrieved.rawPayloadJson,
    normalizedPayload: retrieved.normalizedLead,
  });

  await recordAuditLog({
    userId,
    action: "google_lead_retrieval.fetch_single",
    entityType: "ad_incoming_leads",
    entityId: staged.incomingLeadId,
    newData: {
      created: staged.created,
      retrievalSource: retrieved.retrievalSource,
      hasCampaignId: Boolean(retrieved.internalCampaignId),
      hasFormId: Boolean(retrieved.internalFormId),
    },
  });

  return {
    incomingLeadId: staged.incomingLeadId,
    created: staged.created,
    retrievalSource: retrieved.retrievalSource,
    normalizedLead: retrieved.normalizedLead,
  };
}

export async function getGoogleIncomingLeadsPreview(
  query: GoogleIncomingLeadsQuery
) {
  return listGoogleIncomingLeads(query);
}
