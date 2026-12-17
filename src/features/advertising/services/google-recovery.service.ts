import crypto from "crypto";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_RECONCILIATION_JOB_TYPE,
  GOOGLE_RECONCILIATION_LEASE_TTL_MS,
  GOOGLE_RECONCILIATION_MAX_ACCOUNTS_PER_RUN,
  GOOGLE_RECONCILIATION_OVERLAP_MS,
  GOOGLE_SYNC_JOB_TYPE,
  getGoogleReconciliationIntervalMinutes,
  getGoogleReconciliationLookbackHours,
} from "../constants/google.constants";
import { fetchGoogleLeadFormSubmissionsByDateRange } from "../providers/google/google-ads.client";
import {
  findGoogleConnection,
  markGoogleConnectionStatus,
} from "../repositories/google-connection.repository";
import {
  resolveLocalGoogleLeadHierarchy,
  upsertGoogleIncomingLead,
} from "../repositories/google-lead-retrieval.repository";
import {
  acquireGoogleReconciliationJobLock,
  appendGoogleReconciliationLog,
  backfillMissingGoogleIncomingLeadLinks,
  enqueueGoogleReconciliationJob,
  finalizeGoogleReconciliationJob,
  findActiveGoogleAccountsForReconciliation,
  renewGoogleReconciliationJobLease,
  requeueFailedGoogleSyncJobs,
  updateGoogleAccountReconciliationCheckpoint,
} from "../repositories/google-recovery.repository";
import { updateGoogleSyncAccountAccessibility } from "../repositories/google-sync.repository";
import { normalizedLeadSchema } from "../schemas/advertising.schema";
import {
  googleReconcileRequestSchema,
  googleReconciliationJobMetadataSchema,
  googleRetryJobsRequestSchema,
  type GoogleReconcileRequest,
  type GoogleRetryJobsRequest,
} from "../schemas/google-recovery.schema";
import type { GoogleOwnershipScope } from "../schemas/google-oauth.schema";
import type { NormalizedLead } from "../types";
import { classifyGoogleIntegrationError } from "../utils/google-error-classifier";
import { processPendingGoogleLeadProcessingJobs } from "./google-lead-processing.service";
import { processPendingGoogleLeadRetrievalJobs } from "./google-lead-retrieval.service";
import {
  runWithGoogleAuthRetry,
  type GoogleOAuthDeps,
} from "./google-oauth.service";
import { syncGoogleMetadata } from "./google-sync.service";
import { normalizeGoogleLeadPayload } from "./lead-normalizer.service";

export interface GoogleReconciliationRunSummary {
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
  accountBackfill: {
    accountsChecked: number;
    accountsFailed: number;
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

function parseSubmissionTimestampMs(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Date.parse(raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function runGoogleReconciliation(options?: {
  source?: "cron" | "manual";
  connectionId?: string;
  accountId?: string;
  lookbackHours?: number;
  triggeredByUserId?: string;
  fetchSubmissionsFn?: typeof fetchGoogleLeadFormSubmissionsByDateRange;
  oauthDeps?: GoogleOAuthDeps;
}): Promise<GoogleReconciliationRunSummary> {
  const source = options?.source ?? "cron";
  const intervalMinutes = getGoogleReconciliationIntervalMinutes();
  const lockOwnerId = `google-reconcile:${crypto.randomUUID()}`;

  const { jobId, recoveredStaleLock, claimedMetadata } =
    await acquireGoogleReconciliationJobLock({
      lockOwnerId,
      leaseTtlMs: GOOGLE_RECONCILIATION_LEASE_TTL_MS,
      connectionId: options?.connectionId ?? null,
      source,
      metadata: {
        lookbackHours: options?.lookbackHours ?? null,
        intervalMinutes,
        accountId: options?.accountId ?? null,
      },
    });

  const parsedClaimedMeta = claimedMetadata
    ? googleReconciliationJobMetadataSchema.safeParse(claimedMetadata)
    : null;
  const claimedParams = parsedClaimedMeta?.success ? parsedClaimedMeta.data : null;

  const effectiveConnectionId =
    options?.connectionId ?? claimedParams?.connectionId ?? undefined;
  const effectiveAccountId =
    options?.accountId ?? claimedParams?.accountId ?? undefined;
  const lookbackHours =
    options?.lookbackHours ??
    claimedParams?.lookbackHours ??
    getGoogleReconciliationLookbackHours();

  try {
    // 1. Drain due retrieval & processing retry jobs (and recover stale locks)
    const retrievalQueue = await processPendingGoogleLeadRetrievalJobs({
      triggeredByUserId: options?.triggeredByUserId,
    });

    const processingQueue = await processPendingGoogleLeadProcessingJobs({
      triggeredByUserId: options?.triggeredByUserId,
    });

    // 2. Poll active child accounts within the overlapping lookback window via GAQL
    const accounts = await findActiveGoogleAccountsForReconciliation({
      connectionId: effectiveConnectionId,
      accountId: effectiveAccountId,
      limit: GOOGLE_RECONCILIATION_MAX_ACCOUNTS_PER_RUN,
    });

    let accountsChecked = 0;
    let accountsFailed = 0;
    let leadsFetched = 0;
    let leadsNewlyStaged = 0;
    const haltedConnectionIds = new Set<string>();

    if (accounts.length > 0) {
      const fetchFn =
        options?.fetchSubmissionsFn ?? fetchGoogleLeadFormSubmissionsByDateRange;
      const nowMs = Date.now();
      const lookbackStartMs = nowMs - lookbackHours * 3600_000;

      for (const account of accounts) {
        if (haltedConnectionIds.has(account.connectionId)) {
          continue;
        }

        await renewGoogleReconciliationJobLease({
          jobId,
          lockOwnerId,
          leaseTtlMs: GOOGLE_RECONCILIATION_LEASE_TTL_MS,
        });

        accountsChecked += 1;
        const checkpointSinceMs = account.checkpoint.lastReconciledAt
          ? Math.max(
              lookbackStartMs,
              account.checkpoint.lastReconciledAt - GOOGLE_RECONCILIATION_OVERLAP_MS
            )
          : lookbackStartMs;

        try {
          const scope: GoogleOwnershipScope =
            account.ownershipType === "client" && account.customerId
              ? { ownershipType: "client", customerId: account.customerId }
              : { ownershipType: "ahs", customerId: null };

          const { result: submissionsRes } = await runWithGoogleAuthRetry(
            scope,
            account.connectionId,
            (auth) =>
              fetchFn(
                {
                  ...auth,
                  mccCustomerId: account.mccCustomerId,
                  childCustomerId: account.externalAccountId,
                  sinceMs: checkpointSinceMs,
                  untilMs: nowMs,
                },
                options?.oauthDeps?.fetchFn
              ),
            options?.oauthDeps
          );

          let maxSubmissionMs = account.checkpoint.lastSubmissionAt ?? 0;

          for (const submission of submissionsRes.items) {
            leadsFetched += 1;
            const submissionMs = parseSubmissionTimestampMs(
              submission.submissionDateTime
            );
            if (submissionMs !== null && submissionMs > maxSubmissionMs) {
              maxSubmissionMs = submissionMs;
            }

            const hierarchy = await resolveLocalGoogleLeadHierarchy({
              accountId: account.accountId,
              formExternalId: submission.formId,
              campaignExternalId: submission.campaignId,
              adGroupExternalId: submission.adGroupId,
              adExternalId: submission.adId,
            });

            const normalized = normalizeGoogleLeadPayload(
              { kind: "api", submission },
              {
                formId: submission.formId,
                formName: hierarchy.formName,
                campaignId: submission.campaignId,
                campaignName: hierarchy.campaignName,
                adGroupId: submission.adGroupId,
                adGroupName: hierarchy.adGroupName,
                adId: submission.adId,
                adName: hierarchy.adName,
                gclId: submission.gclid ?? null,
                receivedAt: submission.submissionDateTime ?? null,
              }
            );

            const validated = normalizedLeadSchema.safeParse(normalized);
            if (!validated.success) {
              await appendGoogleReconciliationLog({
                jobId,
                level: "warn",
                message: `Skipped malformed Google submission ${submission.id} during reconciliation.`,
                context: {
                  accountId: account.accountId,
                  externalLeadId: submission.id,
                },
              });
              continue;
            }

            const staged = await upsertGoogleIncomingLead({
              connectionId: account.connectionId,
              accountId: account.accountId,
              campaignId: hierarchy.internalCampaignId,
              formId: hierarchy.internalFormId,
              externalLeadId: submission.id,
              rawPayloadJson: JSON.stringify(submission),
              normalizedPayload: validated.data as NormalizedLead,
            });

            if (staged.created) {
              leadsNewlyStaged += 1;
            }
          }

          await updateGoogleAccountReconciliationCheckpoint({
            accountId: account.accountId,
            patch: {
              lastReconciledAt: nowMs,
              lastSubmissionAt: maxSubmissionMs > 0 ? maxSubmissionMs : undefined,
              lastFetchedCount: submissionsRes.items.length,
              lastErrorCode: null,
              lastErrorOrigin: null,
              lastErrorAt: null,
            },
          });

          await updateGoogleSyncAccountAccessibility({
            accountId: account.accountId,
            connectionId: account.connectionId,
            accessibilityError: null,
          });
        } catch (error) {
          accountsFailed += 1;
          const classified = classifyGoogleIntegrationError(error, {
            jobType: GOOGLE_RECONCILIATION_JOB_TYPE,
          });

          await updateGoogleAccountReconciliationCheckpoint({
            accountId: account.accountId,
            patch: {
              lastErrorCode: classified.errorCode,
              lastErrorOrigin: classified.origin,
              lastErrorAt: Date.now(),
            },
          });

          const scope: GoogleOwnershipScope =
            account.ownershipType === "client" && account.customerId
              ? { ownershipType: "client", customerId: account.customerId }
              : { ownershipType: "ahs", customerId: null };

          if (classified.origin === "google_oauth") {
            haltedConnectionIds.add(account.connectionId);
            await markGoogleConnectionStatus({
              connectionId: account.connectionId,
              ownershipScope: scope,
              status: "expired",
              errorMessage: classified.message,
            }).catch(() => {});
          } else if (classified.isAccessLevelError) {
            haltedConnectionIds.add(account.connectionId);
            await markGoogleConnectionStatus({
              connectionId: account.connectionId,
              ownershipScope: scope,
              status: "error",
              errorMessage: classified.message,
            }).catch(() => {});
          } else if (classified.isRateLimited) {
            haltedConnectionIds.add(account.connectionId);
          } else if (classified.isPermissionDenied) {
            // Child-account permission error: isolate to ad_platform_accounts without breaking MCC
            await updateGoogleSyncAccountAccessibility({
              accountId: account.accountId,
              connectionId: account.connectionId,
              accessibilityError: classified.message,
            }).catch(() => {});
          }

          await appendGoogleReconciliationLog({
            jobId,
            level: classified.isRateLimited ? "warn" : "error",
            message: `Google account ${account.accountName} (${account.externalAccountId}) backfill failed: ${classified.message}`,
            context: {
              accountId: account.accountId,
              connectionId: account.connectionId,
              errorOrigin: classified.origin,
              errorCategory: classified.category,
              errorCode: classified.errorCode,
            },
          });

          logger.warn(
            {
              event: "GOOGLE_RECONCILIATION_ACCOUNT_FAILED",
              accountId: account.accountId,
              connectionId: account.connectionId,
              errorOrigin: classified.origin,
              errorCode: classified.errorCode,
            },
            "Google child account reconciliation failed"
          );
        }
      }
    }

    // 3. Process newly staged leads
    const postBackfillProcessing =
      leadsNewlyStaged > 0
        ? await processPendingGoogleLeadProcessingJobs({
            limit: Math.max(leadsNewlyStaged, 25),
            triggeredByUserId: options?.triggeredByUserId,
          })
        : { claimed: 0, processed: 0, duplicates: 0 };

    // 4. Backfill missing local metadata links
    const metadataBackfill = await backfillMissingGoogleIncomingLeadLinks(
      effectiveConnectionId
    );

    const summary: GoogleReconciliationRunSummary = {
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
      accountBackfill: {
        accountsChecked,
        accountsFailed,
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

    await finalizeGoogleReconciliationJob({
      jobId,
      lockOwnerId,
      status: "completed",
      metadata: summary as unknown as Record<string, unknown>,
      summaryMessage: `Google reconciliation completed (${leadsNewlyStaged} newly staged, ${metadataBackfill.updated} links backfilled).`,
    });

    return summary;
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Google reconciliation failed.";
    await finalizeGoogleReconciliationJob({
      jobId,
      lockOwnerId,
      status: "failed",
      errorMessage: msg,
      summaryMessage: `Google reconciliation failed: ${msg}`,
    }).catch(() => {});
    throw error;
  }
}

export async function triggerManualGoogleReconciliation(
  userId: string,
  rawInput: GoogleReconcileRequest
): Promise<{
  jobId: string;
  status: string;
  alreadyQueued: boolean;
  executed: boolean;
  summary?: GoogleReconciliationRunSummary;
}> {
  const input = googleReconcileRequestSchema.parse(rawInput);
  const scope: GoogleOwnershipScope =
    input.ownershipType === "ahs"
      ? { ownershipType: "ahs", customerId: null }
      : { ownershipType: "client", customerId: input.customerId! };

  const connection = await findGoogleConnection(scope);
  if (!connection || connection.status === "disconnected") {
    throw new AppError(
      "Google Ads account is not connected. Connect Google Ads before running reconciliation.",
      400,
      "GOOGLE_NOT_CONNECTED"
    );
  }

  const queued = await enqueueGoogleReconciliationJob({
    connectionId: connection.id,
    triggeredByUserId: userId,
    lookbackHours: input.lookbackHours,
    accountId: input.accountId,
  });

  await recordAuditLog({
    userId,
    action: "google_reconciliation.trigger",
    entityType: "ad_sync_jobs",
    entityId: queued.jobId,
    newData: {
      connectionId: connection.id,
      alreadyQueued: queued.alreadyQueued,
      runImmediately: input.runImmediately,
      lookbackHours: input.lookbackHours ?? null,
      accountId: input.accountId ?? null,
    },
  });

  if (input.runImmediately && !queued.alreadyQueued) {
    const summary = await runGoogleReconciliation({
      source: "manual",
      connectionId: connection.id,
      accountId: input.accountId,
      lookbackHours: input.lookbackHours,
      triggeredByUserId: userId,
    });
    return {
      jobId: summary.jobId,
      status: "completed",
      alreadyQueued: false,
      executed: true,
      summary,
    };
  }

  return {
    ...queued,
    executed: false,
  };
}

export async function retryGoogleSyncJobs(
  userId: string,
  rawInput: GoogleRetryJobsRequest
): Promise<{
  requeuedCount: number;
  jobIds: string[];
  dispatched: boolean;
}> {
  const input = googleRetryJobsRequestSchema.parse(rawInput);
  const requeued = await requeueFailedGoogleSyncJobs({
    mode: input.mode,
    jobId: input.jobId,
    jobType: input.jobType,
    limit: input.limit,
    triggeredByUserId: userId,
  });

  await recordAuditLog({
    userId,
    action: "google_sync_jobs.manual_retry",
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
    if (requeued.jobTypes.includes(GOOGLE_LEAD_RETRIEVAL_JOB_TYPE)) {
      await processPendingGoogleLeadRetrievalJobs({
        limit: requeued.requeuedCount,
        triggeredByUserId: userId,
      }).catch((err) => {
        logger.warn(
          { err },
          "Immediate retry dispatch for Google retrieval jobs failed"
        );
      });
      dispatched = true;
    }

    if (requeued.jobTypes.includes(GOOGLE_LEAD_PROCESSING_JOB_TYPE)) {
      await processPendingGoogleLeadProcessingJobs({
        limit: requeued.requeuedCount,
        triggeredByUserId: userId,
      }).catch((err) => {
        logger.warn(
          { err },
          "Immediate retry dispatch for Google processing jobs failed"
        );
      });
      dispatched = true;
    }

    if (requeued.jobTypes.includes(GOOGLE_SYNC_JOB_TYPE)) {
      await syncGoogleMetadata(userId, {
        ownershipType: "ahs",
        customerId: null,
      }).catch((err) => {
        logger.warn(
          { err },
          "Immediate retry dispatch for Google metadata sync failed"
        );
      });
      dispatched = true;
    }

    if (requeued.jobTypes.includes(GOOGLE_RECONCILIATION_JOB_TYPE)) {
      await runGoogleReconciliation({
        source: "manual",
        triggeredByUserId: userId,
      }).catch((err) => {
        logger.warn(
          { err },
          "Immediate retry dispatch for Google reconciliation failed"
        );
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
