import crypto from "crypto";
import { db } from "@/db";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  GOOGLE_LEAD_PROCESSING_BATCH_LIMIT,
  GOOGLE_LEAD_PROCESSING_LEASE_TTL_MS,
} from "../constants/google.constants";
import { normalizedLeadSchema } from "../schemas/advertising.schema";
import { googleLeadProcessingJobMetadataSchema } from "../schemas/google-lead.schema";
import {
  claimNextPendingGoogleLeadProcessingJob,
  finalizeGoogleLeadProcessingJob,
  findGoogleIncomingLeadForProcessing,
  markGoogleIncomingLeadQuarantined,
  resolveInternalGoogleAdId,
  scheduleGoogleLeadProcessingRetryOrFail,
  withGoogleProcessingSqliteRetry,
  type GoogleIncomingLeadRecord,
} from "../repositories/google-lead-processing.repository";
import { processStagedIncomingLead } from "./lead-intake.service";
import type { IntakeResult, NormalizedLead } from "../types";

export interface ProcessSingleGoogleLeadResult {
  incomingLeadId: string;
  outcome:
    | "processed"
    | "duplicate_detected"
    | "quarantined"
    | "already_processed"
    | "already_duplicate";
  crmLeadId: string | null;
  duplicateOfLeadId: string | null;
  assignedOwnerId: string | null;
  reason?: string | null;
}

export interface ProcessGoogleLeadProcessingJobsSummary {
  claimed: number;
  processed: number;
  duplicates: number;
  quarantined: number;
  skipped: number;
  retried: number;
  failed: number;
  lockedOut: boolean;
}

function validateStagedGoogleNormalizedPayload(
  row: GoogleIncomingLeadRecord
): { valid: true; normalizedLead: NormalizedLead } | { valid: false; reason: string } {
  if (!row.externalLeadId || row.externalLeadId.trim() === "") {
    return {
      valid: false,
      reason: "Missing externalLeadId on staged Google incoming lead.",
    };
  }

  if (!row.normalizedPayload) {
    return {
      valid: false,
      reason: "Missing normalizedPayload on staged Google incoming lead.",
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(row.normalizedPayload);
  } catch {
    return { valid: false, reason: "Malformed JSON in normalizedPayload." };
  }

  const validated = normalizedLeadSchema.safeParse(parsedJson);
  if (!validated.success) {
    return {
      valid: false,
      reason: "normalizedPayload failed schema validation.",
    };
  }

  const lead = validated.data as NormalizedLead;
  const hasRealName = Boolean(
    lead.name && lead.name.trim() !== "" && lead.name.trim() !== "Unnamed Lead"
  );
  const hasPhone = Boolean(lead.phone && lead.phone.trim() !== "");
  const hasEmail = Boolean(lead.email && lead.email.trim() !== "");

  if (!hasRealName && !hasPhone && !hasEmail) {
    return {
      valid: false,
      reason:
        "Google lead has no usable contact identity (missing name, phone, and email).",
    };
  }

  return { valid: true, normalizedLead: lead };
}

/**
 * Atomically processes a single staged `ad_incoming_leads` Google record into the CRM Leads module.
 * Enforces in-transaction idempotency, lockOwnerId job fencing (when invoked by a worker),
 * and strictly post-commit side effects (audit log, notification, cache invalidation).
 */
export async function processSingleStagedGoogleLead(params: {
  incomingLeadId: string;
  triggeredByUserId?: string;
  allowRetryStatuses?: boolean;
  jobContext?: {
    jobId: string;
    lockOwnerId: string;
    currentMetadata: string | null;
  };
}): Promise<ProcessSingleGoogleLeadResult> {
  const allowRetryStatuses = params.allowRetryStatuses ?? true;

  let postCommitEffects: (() => Promise<void>) | undefined;

  const result = await withGoogleProcessingSqliteRetry(() =>
    db.transaction(async (tx): Promise<ProcessSingleGoogleLeadResult> => {
      const row = await findGoogleIncomingLeadForProcessing(
        params.incomingLeadId,
        tx
      );
      if (!row) {
        throw new AppError(
          "Staged Google incoming lead not found.",
          404,
          "GOOGLE_INCOMING_LEAD_NOT_FOUND"
        );
      }

      if (row.status === "processed" || row.crmLeadId) {
        if (params.jobContext) {
          const finalized = await finalizeGoogleLeadProcessingJob(
            {
              jobId: params.jobContext.jobId,
              lockOwnerId: params.jobContext.lockOwnerId,
              incomingLeadId: row.id,
              outcome: "already_processed",
              crmLeadId: row.crmLeadId,
              currentMetadata: params.jobContext.currentMetadata,
            },
            tx
          );
          if (!finalized) {
            throw new AppError(
              "Processing job lease lost.",
              409,
              "GOOGLE_JOB_LEASE_LOST"
            );
          }
        }
        return {
          incomingLeadId: row.id,
          outcome: "already_processed",
          crmLeadId: row.crmLeadId ?? null,
          duplicateOfLeadId: row.duplicateOfLeadId ?? null,
          assignedOwnerId: null,
        };
      }

      if (row.status === "duplicate_detected") {
        if (params.jobContext) {
          const finalized = await finalizeGoogleLeadProcessingJob(
            {
              jobId: params.jobContext.jobId,
              lockOwnerId: params.jobContext.lockOwnerId,
              incomingLeadId: row.id,
              outcome: "already_duplicate",
              duplicateOfLeadId: row.duplicateOfLeadId,
              currentMetadata: params.jobContext.currentMetadata,
            },
            tx
          );
          if (!finalized) {
            throw new AppError(
              "Processing job lease lost.",
              409,
              "GOOGLE_JOB_LEASE_LOST"
            );
          }
        }
        return {
          incomingLeadId: row.id,
          outcome: "already_duplicate",
          crmLeadId: null,
          duplicateOfLeadId: row.duplicateOfLeadId ?? null,
          assignedOwnerId: null,
        };
      }

      if (
        (row.status === "failed" || row.status === "quarantined") &&
        !allowRetryStatuses
      ) {
        throw new AppError(
          `Incoming lead is in '${row.status}' status and retry is disabled.`,
          409,
          "GOOGLE_INCOMING_LEAD_NOT_ELIGIBLE"
        );
      }

      const validation = validateStagedGoogleNormalizedPayload(row);
      if (!validation.valid) {
        await markGoogleIncomingLeadQuarantined(row.id, validation.reason, tx);

        if (params.jobContext) {
          const finalized = await finalizeGoogleLeadProcessingJob(
            {
              jobId: params.jobContext.jobId,
              lockOwnerId: params.jobContext.lockOwnerId,
              incomingLeadId: row.id,
              outcome: "quarantined",
              currentMetadata: params.jobContext.currentMetadata,
            },
            tx
          );
          if (!finalized) {
            throw new AppError(
              "Processing job lease lost.",
              409,
              "GOOGLE_JOB_LEASE_LOST"
            );
          }
        }

        return {
          incomingLeadId: row.id,
          outcome: "quarantined",
          crmLeadId: null,
          duplicateOfLeadId: null,
          assignedOwnerId: null,
          reason: validation.reason,
        };
      }

      const internalAdId = await resolveInternalGoogleAdId(
        {
          accountId: row.accountId,
          externalAdId: validation.normalizedLead.adId ?? null,
        },
        tx
      );

      const intakeResult: IntakeResult = await processStagedIncomingLead({
        incomingLeadId: row.id,
        platform: "google",
        normalizedLead: validation.normalizedLead,
        connectionId: row.connectionId,
        accountId: row.accountId,
        campaignId: row.campaignId,
        adId: internalAdId,
        creatorId: params.triggeredByUserId ?? null,
        tx,
        deferSideEffects: true,
      });

      postCommitEffects = intakeResult.postCommitEffects;

      const outcome =
        intakeResult.status === "duplicate_detected"
          ? "duplicate_detected"
          : "processed";

      if (params.jobContext) {
        const finalized = await finalizeGoogleLeadProcessingJob(
          {
            jobId: params.jobContext.jobId,
            lockOwnerId: params.jobContext.lockOwnerId,
            incomingLeadId: row.id,
            outcome,
            crmLeadId: intakeResult.crmLeadId ?? null,
            duplicateOfLeadId: intakeResult.duplicateOfLeadId ?? null,
            currentMetadata: params.jobContext.currentMetadata,
          },
          tx
        );
        if (!finalized) {
          throw new AppError(
            "Processing job lease lost.",
            409,
            "GOOGLE_JOB_LEASE_LOST"
          );
        }
      }

      return {
        incomingLeadId: row.id,
        outcome,
        crmLeadId: intakeResult.crmLeadId ?? null,
        duplicateOfLeadId: intakeResult.duplicateOfLeadId ?? null,
        assignedOwnerId: intakeResult.assignedOwnerId ?? null,
      };
    })
  );

  if (postCommitEffects) {
    await postCommitEffects().catch((err) => {
      logger.warn(
        { err, incomingLeadId: result.incomingLeadId, crmLeadId: result.crmLeadId },
        "Post-commit Google lead side effects failed"
      );
    });
  }

  return result;
}

/**
 * Processes pending / due retrying `google_lead_processing` jobs in `ad_sync_jobs`.
 */
export async function processPendingGoogleLeadProcessingJobs(options?: {
  limit?: number;
  triggeredByUserId?: string;
}): Promise<ProcessGoogleLeadProcessingJobsSummary> {
  const limit = Math.max(1, options?.limit ?? GOOGLE_LEAD_PROCESSING_BATCH_LIMIT);
  const lockOwnerId = `google-lead-processor:${crypto.randomUUID()}`;
  const summary: ProcessGoogleLeadProcessingJobsSummary = {
    claimed: 0,
    processed: 0,
    duplicates: 0,
    quarantined: 0,
    skipped: 0,
    retried: 0,
    failed: 0,
    lockedOut: false,
  };

  for (let i = 0; i < limit; i++) {
    const claim = await claimNextPendingGoogleLeadProcessingJob({
      lockOwnerId,
      leaseTtlMs: GOOGLE_LEAD_PROCESSING_LEASE_TTL_MS,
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
      typeof googleLeadProcessingJobMetadataSchema.safeParse
    >;
    try {
      const json = job.metadata ? JSON.parse(job.metadata) : null;
      parsedMeta = googleLeadProcessingJobMetadataSchema.safeParse(json);
    } catch {
      parsedMeta = googleLeadProcessingJobMetadataSchema.safeParse(null);
    }

    const incomingLeadId = parsedMeta.success
      ? parsedMeta.data.incomingLeadId
      : job.idempotencyKey;

    if (!incomingLeadId) {
      await scheduleGoogleLeadProcessingRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        incomingLeadId: null,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable: false,
        errorCode: "GOOGLE_PROCESSING_JOB_METADATA_INVALID",
        errorMessage: "Invalid google_lead_processing job metadata.",
      });
      summary.failed += 1;
      continue;
    }

    try {
      const outcome = await processSingleStagedGoogleLead({
        incomingLeadId,
        triggeredByUserId: options?.triggeredByUserId,
        allowRetryStatuses: true,
        jobContext: {
          jobId: job.id,
          lockOwnerId,
          currentMetadata: job.metadata,
        },
      });

      if (outcome.outcome === "processed") {
        summary.processed += 1;
      } else if (outcome.outcome === "duplicate_detected") {
        summary.duplicates += 1;
      } else if (outcome.outcome === "quarantined") {
        summary.quarantined += 1;
      } else {
        summary.skipped += 1;
      }
    } catch (error) {
      const errorCode =
        error instanceof AppError && error.errorCode
          ? error.errorCode
          : "GOOGLE_LEAD_PROCESSING_ERROR";
      const message =
        error instanceof Error
          ? error.message
          : "Unexpected error processing Google lead.";

      if (errorCode === "GOOGLE_JOB_LEASE_LOST") {
        summary.lockedOut = true;
        break;
      }

      const retryable = errorCode !== "GOOGLE_INCOMING_LEAD_NOT_FOUND";
      const retryResult = await scheduleGoogleLeadProcessingRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        incomingLeadId,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable,
        errorCode,
        errorMessage: message,
      });

      if (retryResult.outcome === "retrying") {
        summary.retried += 1;
      } else if (retryResult.outcome === "failed") {
        summary.failed += 1;
      } else {
        summary.lockedOut = true;
        break;
      }

      logger.warn(
        {
          event: "GOOGLE_LEAD_PROCESSING_JOB_ERROR",
          jobId: job.id,
          incomingLeadId,
          errorCode,
          outcome: retryResult.outcome,
          retryCount: retryResult.nextRetryCount,
        },
        "Google lead processing job failed or scheduled for retry"
      );
    }
  }

  if (options?.triggeredByUserId && summary.claimed > 0) {
    await recordAuditLog({
      userId: options.triggeredByUserId,
      action: "google_lead_processing.process_batch",
      entityType: "ad_sync_jobs",
      entityId: "google_lead_processing",
      newData: summary,
    }).catch((err) => {
      logger.warn(
        { err },
        "Failed to record audit log for Google lead processing batch"
      );
    });
  }

  return summary;
}
