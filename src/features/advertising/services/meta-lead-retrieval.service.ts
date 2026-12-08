import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { decryptSecret } from "../utils/encryption";
import {
  getMetaGraphApiVersion,
  META_LEAD_RETRIEVAL_BATCH_LIMIT,
  META_LEAD_RETRIEVAL_LEASE_TTL_MS,
} from "../constants/meta.constants";
import { normalizedLeadSchema } from "../schemas/advertising.schema";
import {
  metaLeadRetrievalJobMetadataSchema,
  type MetaIncomingLeadsQuery,
} from "../schemas/meta-lead.schema";
import { fetchMetaLeadById } from "../providers/meta/meta-lead.client";
import { MetaGraphError } from "../providers/meta/meta-graph.client";
import { markMetaConnectionHealthById } from "../repositories/meta-connection.repository";
import {
  claimNextPendingMetaLeadRetrievalJob,
  findMetaPageForLeadRetrieval,
  listMetaIncomingLeads,
  persistRetrievedMetaLeadAndFinalizeJob,
  renewMetaLeadRetrievalJobLease,
  resolveLocalMetaLeadHierarchy,
  scheduleMetaLeadRetrievalRetryOrFail,
  upsertMetaIncomingLead,
} from "../repositories/meta-lead-retrieval.repository";
import { normalizeMetaLeadPayload } from "./lead-normalizer.service";
import { processPendingMetaLeadProcessingJobs } from "./meta-lead-processing.service";
import { getMetaWebhookEnvConfig } from "./meta-webhook.service";
import type { NormalizedLead } from "../types";

export interface RetrieveMetaLeadResult {
  externalLeadId: string;
  rawPayloadJson: string;
  normalizedLead: NormalizedLead;
  connectionId: string;
  accountId: string;
  internalCampaignId: string | null;
  internalFormId: string | null;
}

export interface ProcessMetaLeadJobsSummary {
  claimed: number;
  succeeded: number;
  retried: number;
  failed: number;
  lockedOut: boolean;
}

function classifyRetrievalError(error: unknown): {
  retryable: boolean;
  errorCode: string;
  message: string;
  isRateLimited: boolean;
  isTokenExpired: boolean;
  isPermissionRevoked: boolean;
  retryAfterMs: number | null;
} {
  if (error instanceof MetaGraphError) {
    const code = error.errorCode ?? "META_LEAD_RETRIEVAL_ERROR";
    const retryable =
      code === "META_GRAPH_API_TRANSIENT_ERROR" ||
      code === "META_GRAPH_API_RATE_LIMITED" ||
      code === "META_GRAPH_API_TIMEOUT";

    return {
      retryable,
      errorCode: code,
      message: error.message,
      isRateLimited: error.isRateLimited,
      isTokenExpired: error.isTokenExpired,
      isPermissionRevoked: error.isPermissionRevoked,
      retryAfterMs: error.retryAfterMs ?? null,
    };
  }

  if (error instanceof AppError) {
    const code = error.errorCode ?? "META_LEAD_RETRIEVAL_ERROR";
    const retryable =
      code === "META_GRAPH_API_TRANSIENT_ERROR" ||
      code === "META_GRAPH_API_RATE_LIMITED" ||
      code === "META_GRAPH_API_TIMEOUT";

    return {
      retryable,
      errorCode: code,
      message: error.message,
      isRateLimited: code === "META_GRAPH_API_RATE_LIMITED",
      isTokenExpired: code === "META_TOKEN_EXPIRED",
      isPermissionRevoked: code === "META_PERMISSION_REVOKED",
      retryAfterMs: null,
    };
  }

  return {
    retryable: true,
    errorCode: "META_LEAD_RETRIEVAL_UNEXPECTED_ERROR",
    message: error instanceof Error ? error.message : "Unexpected error retrieving Meta lead.",
    isRateLimited: false,
    isTokenExpired: false,
    isPermissionRevoked: false,
    retryAfterMs: null,
  };
}

/**
 * Fetches a single lead from Meta Graph API (`GET /{leadgen_id}`), enriches missing
 * hierarchy metadata from local synced tables, and normalizes to `NormalizedLead`.
 */
export async function retrieveAndNormalizeMetaLead(params: {
  leadgenId: string;
  pageAccountId?: string;
  pageExternalId?: string;
  fallbackHints?: {
    formId?: string | null;
    adId?: string | null;
    adGroupId?: string | null;
    createdTime?: number | null;
  };
}): Promise<RetrieveMetaLeadResult> {
  const page = await findMetaPageForLeadRetrieval({
    accountId: params.pageAccountId,
    pageExternalId: params.pageExternalId,
  });

  if (!page || page.connectionStatus !== "connected" || page.status !== "connected") {
    throw new AppError(
      "Connected Facebook Page is unavailable for Meta lead retrieval.",
      409,
      "META_PAGE_NOT_CONNECTED"
    );
  }

  if (!page.accessToken) {
    throw new AppError(
      "Facebook Page access token is missing. Please reconnect Meta.",
      401,
      "META_TOKEN_EXPIRED"
    );
  }

  const pageAccessToken = decryptSecret(page.accessToken);
  const envConfig = getMetaWebhookEnvConfig();
  const graphApiVersion = getMetaGraphApiVersion();

  const rawLead = await fetchMetaLeadById({
    leadgenId: params.leadgenId,
    pageAccessToken,
    appSecret: envConfig.META_APP_SECRET,
    graphApiVersion,
  });

  const effectiveFormId = rawLead.form_id ?? params.fallbackHints?.formId ?? null;
  const effectiveAdId = rawLead.ad_id ?? params.fallbackHints?.adId ?? null;

  const localHierarchy = await resolveLocalMetaLeadHierarchy({
    accountId: page.id,
    externalFormId: effectiveFormId,
    externalAdId: effectiveAdId,
  });

  const normalized = normalizeMetaLeadPayload(rawLead, {
    pageId: page.externalAccountId,
    formId: effectiveFormId,
    formName: localHierarchy.formName,
    adId: effectiveAdId,
    adName: rawLead.ad_name ?? localHierarchy.adName,
    adGroupId: rawLead.adset_id ?? params.fallbackHints?.adGroupId ?? localHierarchy.externalAdGroupId,
    adGroupName: rawLead.adset_name ?? localHierarchy.adGroupName,
    campaignId: rawLead.campaign_id ?? localHierarchy.externalCampaignId,
    campaignName: rawLead.campaign_name ?? localHierarchy.campaignName,
    createdTime: params.fallbackHints?.createdTime ?? null,
  });

  const validated = normalizedLeadSchema.safeParse(normalized);
  if (!validated.success) {
    throw new AppError(
      "Normalized Meta lead failed schema validation.",
      422,
      "META_LEAD_NORMALIZATION_INVALID"
    );
  }

  return {
    externalLeadId: rawLead.id,
    rawPayloadJson: JSON.stringify(rawLead),
    normalizedLead: validated.data as NormalizedLead,
    connectionId: page.connectionId,
    accountId: page.id,
    internalCampaignId: localHierarchy.internalCampaignId,
    internalFormId: localHierarchy.internalFormId,
  };
}

/**
 * Processes pending / due retrying `meta_lead_retrieval` jobs in `ad_sync_jobs`.
 * Stages leads in `ad_incoming_leads` (`status = 'pending'`) without creating CRM leads.
 */
export async function processPendingMetaLeadRetrievalJobs(options?: {
  limit?: number;
  triggeredByUserId?: string;
  autoProcess?: boolean;
}): Promise<ProcessMetaLeadJobsSummary> {
  const limit = Math.max(1, options?.limit ?? META_LEAD_RETRIEVAL_BATCH_LIMIT);
  const lockOwnerId = `meta-lead-worker:${crypto.randomUUID()}`;
  const summary: ProcessMetaLeadJobsSummary = {
    claimed: 0,
    succeeded: 0,
    retried: 0,
    failed: 0,
    lockedOut: false,
  };

  const haltedConnectionIds = new Set<string>();

  for (let i = 0; i < limit; i++) {
    const claim = await claimNextPendingMetaLeadRetrievalJob({
      lockOwnerId,
      leaseTtlMs: META_LEAD_RETRIEVAL_LEASE_TTL_MS,
      excludeConnectionIds: haltedConnectionIds.size > 0 ? Array.from(haltedConnectionIds) : undefined,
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

    let parsedMeta: ReturnType<typeof metaLeadRetrievalJobMetadataSchema.safeParse>;
    try {
      const json = job.metadata ? JSON.parse(job.metadata) : null;
      parsedMeta = metaLeadRetrievalJobMetadataSchema.safeParse(json);
    } catch {
      parsedMeta = metaLeadRetrievalJobMetadataSchema.safeParse(null);
    }

    if (!parsedMeta.success) {
      await scheduleMetaLeadRetrievalRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        webhookEventId: job.webhookEventId,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable: false,
        errorCode: "META_JOB_METADATA_INVALID",
        errorMessage: "Invalid meta_lead_retrieval job metadata.",
      });
      summary.failed += 1;
      continue;
    }

    const meta = parsedMeta.data;

    try {
      const retrieved = await retrieveAndNormalizeMetaLead({
        leadgenId: meta.leadgenId,
        pageAccountId: meta.accountId,
        pageExternalId: meta.pageId,
        fallbackHints: {
          formId: meta.formId ?? null,
          adId: meta.adId ?? null,
          adGroupId: meta.adGroupId ?? null,
          createdTime: meta.createdTime ?? null,
        },
      });

      await renewMetaLeadRetrievalJobLease(
        job.id,
        lockOwnerId,
        META_LEAD_RETRIEVAL_LEASE_TTL_MS
      );

      const persisted = await persistRetrievedMetaLeadAndFinalizeJob({
        jobId: job.id,
        lockOwnerId,
        webhookEventId: job.webhookEventId,
        currentMetadata: job.metadata,
        connectionId: retrieved.connectionId,
        accountId: retrieved.accountId,
        campaignId: retrieved.internalCampaignId,
        formId: retrieved.internalFormId,
        externalLeadId: retrieved.externalLeadId,
        rawPayloadJson: retrieved.rawPayloadJson,
        normalizedPayload: retrieved.normalizedLead,
      });

      if (persisted.finalized) {
        summary.succeeded += 1;
        logger.info(
          {
            event: "META_LEAD_RETRIEVED_STAGED",
            jobId: job.id,
            incomingLeadId: persisted.incomingLeadId,
            hasCampaignId: Boolean(retrieved.internalCampaignId),
            hasFormId: Boolean(retrieved.internalFormId),
          },
          "Retrieved and staged Meta lead"
        );
      } else {
        summary.lockedOut = true;
        break;
      }
    } catch (error) {
      const classified = classifyRetrievalError(error);

      if (classified.isTokenExpired) {
        haltedConnectionIds.add(meta.connectionId);
        await markMetaConnectionHealthById({
          connectionId: meta.connectionId,
          status: "expired",
          errorMessage: classified.message,
          metadataPatch: {
            errorCode: "META_TOKEN_EXPIRED",
            requiresReauthorization: true,
            lastAuthFailureAt: Date.now(),
          },
        }).catch(() => {});
      } else if (classified.isPermissionRevoked) {
        haltedConnectionIds.add(meta.connectionId);
        await markMetaConnectionHealthById({
          connectionId: meta.connectionId,
          status: "error",
          errorMessage: classified.message,
          metadataPatch: {
            errorCode: "META_PERMISSION_REVOKED",
            requiresReauthorization: true,
            lastAuthFailureAt: Date.now(),
          },
        }).catch(() => {});
      } else if (classified.isRateLimited) {
        haltedConnectionIds.add(meta.connectionId);
      }

      const result = await scheduleMetaLeadRetrievalRetryOrFail({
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

      if (classified.isRateLimited) {
        const cooldownMs =
          result.backoffMs > 0
            ? result.backoffMs
            : classified.retryAfterMs && classified.retryAfterMs > 0
              ? classified.retryAfterMs
              : 60_000;
        const rateLimitNow = Date.now();
        await markMetaConnectionHealthById({
          connectionId: meta.connectionId,
          status: "connected",
          errorMessage: null,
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
          event: "META_LEAD_RETRIEVAL_JOB_ERROR",
          jobId: job.id,
          errorCode: classified.errorCode,
          outcome: result.outcome,
          retryCount: result.nextRetryCount,
        },
        "Meta lead retrieval job failed or scheduled for retry"
      );
    }
  }

  if (options?.triggeredByUserId && summary.claimed > 0) {
    await recordAuditLog({
      userId: options.triggeredByUserId,
      action: "meta_lead_retrieval.process_batch",
      entityType: "ad_sync_jobs",
      entityId: "meta_lead_retrieval",
      newData: summary,
    });
  }

  if (summary.succeeded > 0 && options?.autoProcess !== false) {
    await processPendingMetaLeadProcessingJobs({
      limit: summary.succeeded,
      triggeredByUserId: options?.triggeredByUserId,
    }).catch((err) => {
      logger.warn({ err }, "Post-retrieval Meta lead processing dispatch failed");
    });
  }

  return summary;
}

/**
 * SuperAdmin-triggered single lead fetch & idempotent staging in `ad_incoming_leads`.
 */
export async function retrieveAndStageSingleMetaLead(
  userId: string,
  input: { leadgenId: string; pageExternalId: string },
  options?: { autoProcess?: boolean }
) {
  const retrieved = await retrieveAndNormalizeMetaLead({
    leadgenId: input.leadgenId,
    pageExternalId: input.pageExternalId,
  });

  const staged = await upsertMetaIncomingLead({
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
    action: "meta_lead_retrieval.fetch_single",
    entityType: "ad_incoming_leads",
    entityId: staged.incomingLeadId,
    newData: {
      created: staged.created,
      hasCampaignId: Boolean(retrieved.internalCampaignId),
      hasFormId: Boolean(retrieved.internalFormId),
    },
  });

  if (options?.autoProcess !== false) {
    await processPendingMetaLeadProcessingJobs({
      limit: 5,
      triggeredByUserId: userId,
    }).catch((err) => {
      logger.warn(
        { err, incomingLeadId: staged.incomingLeadId },
        "Post-fetch Meta lead processing dispatch failed"
      );
    });
  }

  return {
    incomingLeadId: staged.incomingLeadId,
    created: staged.created,
    normalizedLead: retrieved.normalizedLead,
  };
}

export async function getMetaIncomingLeadsPreview(query: MetaIncomingLeadsQuery) {
  return listMetaIncomingLeads(query);
}
