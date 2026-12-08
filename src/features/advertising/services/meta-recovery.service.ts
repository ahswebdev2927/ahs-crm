import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  getMetaGraphApiVersion,
  getMetaReconciliationIntervalMinutes,
  getMetaReconciliationLookbackHours,
  META_LEAD_PROCESSING_JOB_TYPE,
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_RATE_LIMIT_BACKOFF_BASE_MS,
  META_RECONCILIATION_LEASE_TTL_MS,
  META_RECONCILIATION_MAX_FORMS_PER_RUN,
  META_RECONCILIATION_MAX_PAGES_PER_FORM,
  META_RECONCILIATION_OVERLAP_MS,
} from "../constants/meta.constants";
import { fetchMetaLeadsForForm } from "../providers/meta/meta-lead.client";
import { MetaGraphError } from "../providers/meta/meta-graph.client";
import {
  findMetaConnection,
  markMetaConnectionHealthById,
} from "../repositories/meta-connection.repository";
import {
  resolveLocalMetaLeadHierarchy,
  upsertMetaIncomingLead,
} from "../repositories/meta-lead-retrieval.repository";
import {
  acquireMetaReconciliationJobLock,
  appendMetaReconciliationLog,
  backfillMissingIncomingLeadLinks,
  enqueueMetaReconciliationJob,
  finalizeMetaReconciliationJob,
  findActiveMetaFormsForReconciliation,
  getMetaIntegrationHealthSnapshot,
  renewMetaReconciliationJobLease,
  requeueFailedMetaSyncJobs,
  updateMetaFormReconciliationCheckpoint,
  type MetaIntegrationHealthSnapshot,
} from "../repositories/meta-recovery.repository";
import {
  metaReconciliationJobMetadataSchema,
  type MetaHealthQuery,
  type MetaReconcileRequest,
  type MetaRetryJobsRequest,
} from "../schemas/meta-recovery.schema";
import { decryptSecret } from "../utils/encryption";
import { normalizeMetaLeadPayload } from "./lead-normalizer.service";
import { processPendingMetaLeadProcessingJobs } from "./meta-lead-processing.service";
import { processPendingMetaLeadRetrievalJobs } from "./meta-lead-retrieval.service";
import { getMetaWebhookEnvConfig } from "./meta-webhook.service";

export interface MetaReconciliationRunSummary {
  jobId: string;
  recoveredStaleLock: boolean;
  lookbackHours: number;
  intervalMinutes: number;
  retrievalQueue: {
    claimed: number;
    succeeded: number;
    retried: number;
    failed: number;
  };
  processingQueue: {
    claimed: number;
    processed: number;
    duplicates: number;
    quarantined: number;
    retried: number;
    failed: number;
  };
  formBackfill: {
    formsChecked: number;
    formsFailed: number;
    leadsFetched: number;
    leadsNewlyStaged: number;
    haltedConnections: number;
  };
  postBackfillProcessing: {
    claimed: number;
    processed: number;
    duplicates: number;
  };
  metadataBackfill: {
    inspected: number;
    updated: number;
  };
}

export async function runMetaReconciliation(options?: {
  source?: "cron" | "manual";
  connectionId?: string;
  formId?: string;
  lookbackHours?: number;
  triggeredByUserId?: string;
  fetchFormLeadsFn?: typeof fetchMetaLeadsForForm;
}): Promise<MetaReconciliationRunSummary> {
  const source = options?.source ?? "cron";
  const intervalMinutes = getMetaReconciliationIntervalMinutes();
  const lockOwnerId = `meta-reconcile:${crypto.randomUUID()}`;

  const { jobId, recoveredStaleLock, claimedMetadata } = await acquireMetaReconciliationJobLock({
    lockOwnerId,
    leaseTtlMs: META_RECONCILIATION_LEASE_TTL_MS,
    connectionId: options?.connectionId ?? null,
    source,
    metadata: {
      lookbackHours: options?.lookbackHours ?? null,
      intervalMinutes,
      formId: options?.formId ?? null,
    },
  });

  const parsedClaimedMeta = claimedMetadata
    ? metaReconciliationJobMetadataSchema.safeParse(claimedMetadata)
    : null;
  const claimedParams = parsedClaimedMeta?.success ? parsedClaimedMeta.data : null;

  const effectiveConnectionId =
    options?.connectionId ?? claimedParams?.connectionId ?? undefined;
  const effectiveFormId = options?.formId ?? claimedParams?.formId ?? undefined;
  const lookbackHours =
    options?.lookbackHours ??
    claimedParams?.lookbackHours ??
    getMetaReconciliationLookbackHours();

  try {
    // 1. Drain due retrieval & processing retry jobs (and recover stale locks)
    const retrievalQueue = await processPendingMetaLeadRetrievalJobs({
      triggeredByUserId: options?.triggeredByUserId,
      autoProcess: false,
    });

    const processingQueue = await processPendingMetaLeadProcessingJobs({
      triggeredByUserId: options?.triggeredByUserId,
    });

    // 2. Poll active forms on connected Pages within the configurable overlapping lookback window
    const forms = await findActiveMetaFormsForReconciliation({
      connectionId: effectiveConnectionId,
      formId: effectiveFormId,
      limit: META_RECONCILIATION_MAX_FORMS_PER_RUN,
    });

    let formsChecked = 0;
    let formsFailed = 0;
    let leadsFetched = 0;
    let leadsNewlyStaged = 0;
    const haltedConnectionIds = new Set<string>();

    if (forms.length > 0) {
      const envConfig = getMetaWebhookEnvConfig();
      const graphApiVersion = getMetaGraphApiVersion();
      const fetchFn = options?.fetchFormLeadsFn ?? fetchMetaLeadsForForm;
      const nowMs = Date.now();
      const lookbackStartMs = nowMs - lookbackHours * 3600_000;

      for (const form of forms) {
        if (haltedConnectionIds.has(form.connectionId)) {
          continue;
        }

        const leaseRenewed = await renewMetaReconciliationJobLease(
          jobId,
          lockOwnerId,
          META_RECONCILIATION_LEASE_TTL_MS
        );
        if (!leaseRenewed) {
          throw new AppError(
            "Meta reconciliation job lease lost; stopping execution.",
            409,
            "META_JOB_LEASE_LOST"
          );
        }

        formsChecked += 1;
        const checkpointMs = form.checkpoint.lastLeadCreatedTime ?? 0;
        const activeBackfill = form.checkpoint.truncatedBackfill ?? null;
        const sinceMs = Math.max(
          lookbackStartMs,
          checkpointMs > 0 ? checkpointMs - META_RECONCILIATION_OVERLAP_MS : lookbackStartMs
        );
        const resumeAfterCursor = activeBackfill?.afterCursor ?? undefined;
        const untilSeconds =
          !resumeAfterCursor &&
          activeBackfill?.windowUntilMs &&
          activeBackfill.windowUntilMs > 0
            ? Math.max(1, Math.floor(activeBackfill.windowUntilMs / 1000))
            : undefined;

        try {
          const pageAccessToken = decryptSecret(form.encryptedPageAccessToken);
          const fetched = await fetchFn({
            formId: form.externalFormId,
            pageAccessToken,
            appSecret: envConfig.META_APP_SECRET,
            graphApiVersion,
            maxPages: META_RECONCILIATION_MAX_PAGES_PER_FORM,
            untilSeconds,
            afterCursor: resumeAfterCursor,
          });

          let maxCreatedTimeMs = 0;
          let minCreatedTimeMs = Number.POSITIVE_INFINITY;
          let formNewStaged = 0;

          for (const rawLead of fetched.items) {
            const parsedCreatedMs = rawLead.created_time
              ? Date.parse(rawLead.created_time)
              : NaN;
            const leadCreatedMs = Number.isFinite(parsedCreatedMs) ? parsedCreatedMs : nowMs;
            if (leadCreatedMs > maxCreatedTimeMs) {
              maxCreatedTimeMs = leadCreatedMs;
            }
            if (leadCreatedMs < minCreatedTimeMs) {
              minCreatedTimeMs = leadCreatedMs;
            }
            if (leadCreatedMs < sinceMs) {
              continue;
            }

            leadsFetched += 1;

            const localHierarchy = await resolveLocalMetaLeadHierarchy({
              accountId: form.accountId,
              externalFormId: rawLead.form_id ?? form.externalFormId,
              externalAdId: rawLead.ad_id ?? null,
            });

            const normalizedLead = normalizeMetaLeadPayload(rawLead, {
              pageId: form.externalPageId,
              formId: rawLead.form_id ?? form.externalFormId,
              formName: localHierarchy.formName ?? form.formName,
              campaignId: rawLead.campaign_id ?? localHierarchy.externalCampaignId ?? undefined,
              campaignName: rawLead.campaign_name ?? localHierarchy.campaignName ?? undefined,
              adGroupId: rawLead.adset_id ?? localHierarchy.externalAdGroupId ?? undefined,
              adGroupName: rawLead.adset_name ?? localHierarchy.adGroupName ?? undefined,
              adId: rawLead.ad_id ?? undefined,
              adName: rawLead.ad_name ?? localHierarchy.adName ?? undefined,
            });

            const staged = await upsertMetaIncomingLead({
              connectionId: form.connectionId,
              accountId: form.accountId,
              campaignId: localHierarchy.internalCampaignId,
              formId: localHierarchy.internalFormId ?? form.formId,
              externalLeadId: rawLead.id,
              rawPayloadJson: JSON.stringify(rawLead),
              normalizedPayload: normalizedLead,
            });

            if (staged.created) {
              leadsNewlyStaged += 1;
              formNewStaged += 1;
            }
          }

          if (fetched.truncated && Number.isFinite(minCreatedTimeMs)) {
            const targetHighWaterMs = Math.max(
              checkpointMs,
              activeBackfill?.targetHighWaterMs ?? 0,
              maxCreatedTimeMs
            );
            const nextCursor = fetched.nextCursor ?? null;
            const prevUntilMs = activeBackfill?.windowUntilMs ?? 0;
            const nextWindowUntilMs = nextCursor
              ? minCreatedTimeMs
              : activeBackfill && prevUntilMs > 0 && minCreatedTimeMs >= prevUntilMs
                ? Math.max(0, prevUntilMs - 1000)
                : minCreatedTimeMs;

            await appendMetaReconciliationLog(
              jobId,
              "warn",
              `Form "${form.formName}" lead pagination truncated; preserving backfill state for next run.`,
              {
                formId: form.formId,
                externalFormId: form.externalFormId,
                pagesFetched: fetched.pagesFetched,
                itemsFetched: fetched.items.length,
                hasNextCursor: Boolean(nextCursor),
                nextWindowUntilMs,
                sinceMs,
              }
            ).catch(() => {});

            const pastLookbackWindow = nextCursor
              ? minCreatedTimeMs < sinceMs
              : nextWindowUntilMs <= sinceMs;

            if (pastLookbackWindow) {
              await updateMetaFormReconciliationCheckpoint(form.formId, {
                lastReconciledAt: nowMs,
                lastLeadCreatedTime: targetHighWaterMs > 0 ? targetHighWaterMs : nowMs,
                lastFetchedCount: formNewStaged,
                lastErrorCode: null,
                lastErrorAt: null,
                truncatedBackfill: null,
              });
            } else {
              await updateMetaFormReconciliationCheckpoint(form.formId, {
                lastReconciledAt: nowMs,
                lastLeadCreatedTime: form.checkpoint.lastLeadCreatedTime,
                lastFetchedCount: formNewStaged,
                lastErrorCode: null,
                lastErrorAt: null,
                truncatedBackfill: {
                  targetHighWaterMs,
                  windowUntilMs: nextWindowUntilMs,
                  afterCursor: nextCursor,
                },
              });
            }
          } else {
            const completedHighWaterMs = Math.max(
              checkpointMs,
              activeBackfill?.targetHighWaterMs ?? 0,
              maxCreatedTimeMs
            );
            await updateMetaFormReconciliationCheckpoint(form.formId, {
              lastReconciledAt: nowMs,
              lastLeadCreatedTime: completedHighWaterMs > 0 ? completedHighWaterMs : nowMs,
              lastFetchedCount: formNewStaged,
              lastErrorCode: null,
              lastErrorAt: null,
              truncatedBackfill: null,
            });
          }
        } catch (error) {
          formsFailed += 1;
          const errorCode =
            error instanceof AppError && error.errorCode
              ? error.errorCode
              : "META_FORM_RECONCILIATION_ERROR";

          if (errorCode === "META_TOKEN_EXPIRED") {
            haltedConnectionIds.add(form.connectionId);
            await markMetaConnectionHealthById({
              connectionId: form.connectionId,
              status: "expired",
              errorMessage:
                error instanceof Error ? error.message : "Meta token expired during reconciliation.",
              metadataPatch: {
                errorCode: "META_TOKEN_EXPIRED",
                requiresReauthorization: true,
                lastAuthFailureAt: nowMs,
              },
            }).catch(() => {});
          } else if (errorCode === "META_PERMISSION_REVOKED") {
            haltedConnectionIds.add(form.connectionId);
            await markMetaConnectionHealthById({
              connectionId: form.connectionId,
              status: "error",
              errorMessage:
                error instanceof Error
                  ? error.message
                  : "Meta permissions revoked during reconciliation.",
              metadataPatch: {
                errorCode: "META_PERMISSION_REVOKED",
                requiresReauthorization: true,
                lastAuthFailureAt: nowMs,
              },
            }).catch(() => {});
          } else if (errorCode === "META_GRAPH_API_RATE_LIMITED") {
            haltedConnectionIds.add(form.connectionId);
            const cooldownMs =
              error instanceof MetaGraphError && error.retryAfterMs
                ? error.retryAfterMs
                : META_RATE_LIMIT_BACKOFF_BASE_MS;
            await markMetaConnectionHealthById({
              connectionId: form.connectionId,
              status: "connected",
              errorMessage: null,
              metadataPatch: {
                rateLimitedUntil: nowMs + cooldownMs,
                lastRateLimitAt: nowMs,
              },
            }).catch(() => {});
          }

          const clearedExpiredCursor =
            errorCode === "META_PAGINATION_CURSOR_INVALID" && Boolean(resumeAfterCursor);

          if (clearedExpiredCursor) {
            await appendMetaReconciliationLog(
              jobId,
              "warn",
              `Form "${form.formName}" pagination cursor rejected or expired; clearing cursor for fallback recovery.`,
              {
                formId: form.formId,
                externalFormId: form.externalFormId,
                errorCode,
                hadCursor: true,
                preservedWindowUntilMs: activeBackfill?.windowUntilMs ?? null,
              }
            ).catch(() => {});
          }

          await updateMetaFormReconciliationCheckpoint(form.formId, {
            lastErrorCode: errorCode,
            lastErrorAt: nowMs,
            ...(clearedExpiredCursor
              ? {
                  truncatedBackfill:
                    activeBackfill?.windowUntilMs && activeBackfill.windowUntilMs > sinceMs
                      ? {
                          targetHighWaterMs: activeBackfill.targetHighWaterMs,
                          windowUntilMs: activeBackfill.windowUntilMs,
                          afterCursor: null,
                        }
                      : null,
                }
              : {}),
          }).catch(() => {});

          logger.warn(
            {
              event: "META_FORM_RECONCILIATION_FAILED",
              formId: form.formId,
              externalFormId: form.externalFormId,
              connectionId: form.connectionId,
              errorCode,
            },
            "Meta form reconciliation failed"
          );
        }
      }
    }

    // 3. Process newly staged leads and backfill any missing local metadata links
    const postBackfillProcessing =
      leadsNewlyStaged > 0
        ? await processPendingMetaLeadProcessingJobs({
            limit: Math.max(leadsNewlyStaged, 25),
            triggeredByUserId: options?.triggeredByUserId,
          })
        : { claimed: 0, processed: 0, duplicates: 0 };

    const metadataBackfill = await backfillMissingIncomingLeadLinks(effectiveConnectionId);

    const summary: MetaReconciliationRunSummary = {
      jobId,
      recoveredStaleLock,
      lookbackHours,
      intervalMinutes,
      retrievalQueue: {
        claimed: retrievalQueue.claimed,
        succeeded: retrievalQueue.succeeded,
        retried: retrievalQueue.retried,
        failed: retrievalQueue.failed,
      },
      processingQueue: {
        claimed: processingQueue.claimed,
        processed: processingQueue.processed,
        duplicates: processingQueue.duplicates,
        quarantined: processingQueue.quarantined,
        retried: processingQueue.retried,
        failed: processingQueue.failed,
      },
      formBackfill: {
        formsChecked,
        formsFailed,
        leadsFetched,
        leadsNewlyStaged,
        haltedConnections: haltedConnectionIds.size,
      },
      postBackfillProcessing: {
        claimed: postBackfillProcessing.claimed,
        processed: postBackfillProcessing.processed,
        duplicates: postBackfillProcessing.duplicates,
      },
      metadataBackfill,
    };

    await finalizeMetaReconciliationJob({
      jobId,
      lockOwnerId,
      status: "completed",
      metadata: summary as unknown as Record<string, unknown>,
      summaryMessage: `Meta reconciliation completed (${leadsNewlyStaged} newly staged, ${metadataBackfill.updated} links backfilled).`,
    });

    return summary;
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Meta reconciliation failed.";
    await finalizeMetaReconciliationJob({
      jobId,
      lockOwnerId,
      status: "failed",
      errorMessage: msg,
      summaryMessage: `Meta reconciliation failed: ${msg}`,
    }).catch(() => {});
    throw error;
  }
}

export async function triggerManualMetaReconciliation(
  userId: string,
  input: MetaReconcileRequest
): Promise<{ jobId: string; status: string; alreadyQueued: boolean }> {
  const scope =
    input.ownershipType === "ahs"
      ? ({ ownershipType: "ahs", customerId: null } as const)
      : ({ ownershipType: "client", customerId: input.customerId! } as const);

  const connection = await findMetaConnection(scope);
  if (!connection || connection.status === "disconnected") {
    throw new AppError(
      "Meta Business account is not connected. Connect Meta before running reconciliation.",
      400,
      "META_NOT_CONNECTED"
    );
  }

  const queued = await enqueueMetaReconciliationJob({
    connectionId: connection.id,
    triggeredByUserId: userId,
    lookbackHours: input.lookbackHours,
    formId: input.formId,
  });

  await recordAuditLog({
    userId,
    action: "meta_reconciliation.trigger",
    entityType: "ad_sync_jobs",
    entityId: queued.jobId,
    newData: {
      connectionId: connection.id,
      alreadyQueued: queued.alreadyQueued,
      lookbackHours: input.lookbackHours ?? null,
      formId: input.formId ?? null,
    },
  });

  return queued;
}

export async function retryMetaSyncJobs(
  userId: string,
  input: MetaRetryJobsRequest
): Promise<{
  requeuedCount: number;
  jobIds: string[];
  dispatched: boolean;
}> {
  const requeued = await requeueFailedMetaSyncJobs({
    mode: input.mode,
    jobId: input.jobId,
    jobType: input.jobType,
    limit: input.limit,
    triggeredByUserId: userId,
  });

  await recordAuditLog({
    userId,
    action: "meta_sync_jobs.manual_retry",
    entityType: "ad_sync_jobs",
    entityId: input.jobId ?? "bulk",
    newData: {
      mode: input.mode,
      jobType: input.jobType ?? null,
      requeuedCount: requeued.requeuedCount,
      jobIds: requeued.jobIds,
    },
  });

  let dispatched = false;
  if (input.runImmediately && requeued.requeuedCount > 0) {
    if (requeued.jobTypes.includes(META_LEAD_RETRIEVAL_JOB_TYPE)) {
      await processPendingMetaLeadRetrievalJobs({
        limit: requeued.requeuedCount,
        triggeredByUserId: userId,
      }).catch((err) => {
        logger.warn({ err }, "Immediate retry dispatch for retrieval jobs failed");
      });
      dispatched = true;
    }
    if (requeued.jobTypes.includes(META_LEAD_PROCESSING_JOB_TYPE)) {
      await processPendingMetaLeadProcessingJobs({
        limit: requeued.requeuedCount,
        triggeredByUserId: userId,
      }).catch((err) => {
        logger.warn({ err }, "Immediate retry dispatch for processing jobs failed");
      });
      dispatched = true;
    }
  }

  return {
    requeuedCount: requeued.requeuedCount,
    jobIds: requeued.jobIds,
    dispatched,
  };
}

export async function getMetaConnectionHealth(
  query: MetaHealthQuery
): Promise<MetaIntegrationHealthSnapshot> {
  const scope =
    query.ownershipType === "ahs"
      ? ({ ownershipType: "ahs", customerId: null } as const)
      : ({ ownershipType: "client", customerId: query.customerId! } as const);

  return getMetaIntegrationHealthSnapshot(scope);
}
