import crypto from "crypto";
import { db } from "@/db";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import {
  META_LEAD_PROCESSING_BATCH_LIMIT,
  META_LEAD_PROCESSING_LEASE_TTL_MS,
} from "../constants/meta.constants";
import { normalizedLeadSchema } from "../schemas/advertising.schema";
import { metaLeadProcessingJobMetadataSchema } from "../schemas/meta-lead.schema";
import {
  claimNextPendingMetaLeadProcessingJob,
  finalizeMetaLeadProcessingJob,
  findMetaIncomingLeadForProcessing,
  markIncomingLeadQuarantined,
  resolveInternalMetaAdId,
  scheduleMetaLeadProcessingRetryOrFail,
  withMetaProcessingSqliteRetry,
  type MetaIncomingLeadRecord,
} from "../repositories/meta-lead-processing.repository";
import { processStagedIncomingLead } from "./lead-intake.service";
import type { IntakeResult, NormalizedLead } from "../types";

export interface ProcessSingleMetaLeadResult {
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

export interface ProcessMetaLeadProcessingJobsSummary {
  claimed: number;
  processed: number;
  duplicates: number;
  quarantined: number;
  skipped: number;
  retried: number;
  failed: number;
  lockedOut: boolean;
}

function validateStagedNormalizedPayload(
  row: MetaIncomingLeadRecord
): { valid: true; normalizedLead: NormalizedLead } | { valid: false; reason: string } {
  if (!row.externalLeadId || row.externalLeadId.trim() === "") {
    return { valid: false, reason: "Missing externalLeadId on staged Meta incoming lead." };
  }

  if (!row.normalizedPayload) {
    return { valid: false, reason: "Missing normalizedPayload on staged Meta incoming lead." };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(row.normalizedPayload);
  } catch {
    return { valid: false, reason: "Malformed JSON in normalizedPayload." };
  }

  const validated = normalizedLeadSchema.safeParse(parsedJson);
  if (!validated.success) {
    return { valid: false, reason: "normalizedPayload failed schema validation." };
  }

  const lead = validated.data as NormalizedLead;
  const hasRealName =
    Boolean(lead.name && lead.name.trim() !== "" && lead.name.trim() !== "Unnamed Lead");
  const hasPhone = Boolean(lead.phone && lead.phone.trim() !== "");
  const hasEmail = Boolean(lead.email && lead.email.trim() !== "");

  if (!hasRealName && !hasPhone && !hasEmail) {
    return {
      valid: false,
      reason: "Meta lead has no usable contact identity (missing name, phone, and email).",
    };
  }

  return { valid: true, normalizedLead: lead };
}

/**
 * Atomically processes a single staged `ad_incoming_leads` record into the CRM Leads module.
 * Enforces in-transaction idempotency, lockOwnerId job fencing (when invoked by a worker),
 * and strictly post-commit side effects (audit log, notification, cache invalidation).
 */
export async function processSingleStagedMetaLead(params: {
  incomingLeadId: string;
  triggeredByUserId?: string;
  allowRetryStatuses?: boolean;
  jobContext?: {
    jobId: string;
    lockOwnerId: string;
    currentMetadata: string | null;
  };
}): Promise<ProcessSingleMetaLeadResult> {
  const allowRetryStatuses = params.allowRetryStatuses ?? true;

  let postCommitEffects: (() => Promise<void>) | undefined;

  const result = await withMetaProcessingSqliteRetry(() =>
    db.transaction(async (tx): Promise<ProcessSingleMetaLeadResult> => {
      // 1. Re-read staged incoming lead inside transaction to prevent concurrent double-creation
      const row = await findMetaIncomingLeadForProcessing(params.incomingLeadId, tx);
      if (!row) {
        throw new AppError(
          "Staged Meta incoming lead not found.",
          404,
          "META_INCOMING_LEAD_NOT_FOUND"
        );
      }

      // 2. Idempotency guards: already processed or duplicate_detected
      if (row.status === "processed" || row.crmLeadId) {
        if (params.jobContext) {
          const finalized = await finalizeMetaLeadProcessingJob(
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
            throw new AppError("Processing job lease lost.", 409, "META_JOB_LEASE_LOST");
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
          const finalized = await finalizeMetaLeadProcessingJob(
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
            throw new AppError("Processing job lease lost.", 409, "META_JOB_LEASE_LOST");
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
          "META_INCOMING_LEAD_NOT_ELIGIBLE"
        );
      }

      // 3. Validate normalized payload; quarantine malformed/unusable leads
      const validation = validateStagedNormalizedPayload(row);
      if (!validation.valid) {
        await markIncomingLeadQuarantined(row.id, validation.reason, tx);

        if (params.jobContext) {
          const finalized = await finalizeMetaLeadProcessingJob(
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
            throw new AppError("Processing job lease lost.", 409, "META_JOB_LEASE_LOST");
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

      // 4. Resolve internal adId for 3-tier assignment (Ad Override -> Campaign -> Global -> Unassigned)
      const internalAdId = await resolveInternalMetaAdId(
        {
          accountId: row.accountId,
          externalAdId: validation.normalizedLead.adId ?? null,
        },
        tx
      );

      // 5. Execute shared intake pipeline inside this transaction (deferSideEffects = true)
      const intakeResult: IntakeResult = await processStagedIncomingLead({
        incomingLeadId: row.id,
        platform: "meta",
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
        intakeResult.status === "duplicate_detected" ? "duplicate_detected" : "processed";

      // 6. Finalize job inside the exact same transaction with lockOwnerId fencing
      if (params.jobContext) {
        const finalized = await finalizeMetaLeadProcessingJob(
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
          throw new AppError("Processing job lease lost.", 409, "META_JOB_LEASE_LOST");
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

  // 7. Execute post-commit side effects strictly AFTER transaction commits (non-throwing)
  if (postCommitEffects) {
    await postCommitEffects().catch((err) => {
      logger.warn(
        { err, incomingLeadId: result.incomingLeadId, crmLeadId: result.crmLeadId },
        "Post-commit Meta lead side effects failed"
      );
    });
  }

  return result;
}

/**
 * Processes pending / due retrying `meta_lead_processing` jobs in `ad_sync_jobs`.
 */
export async function processPendingMetaLeadProcessingJobs(options?: {
  limit?: number;
  triggeredByUserId?: string;
}): Promise<ProcessMetaLeadProcessingJobsSummary> {
  const limit = Math.max(1, options?.limit ?? META_LEAD_PROCESSING_BATCH_LIMIT);
  const lockOwnerId = `meta-lead-processor:${crypto.randomUUID()}`;
  const summary: ProcessMetaLeadProcessingJobsSummary = {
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
    const claim = await claimNextPendingMetaLeadProcessingJob({
      lockOwnerId,
      leaseTtlMs: META_LEAD_PROCESSING_LEASE_TTL_MS,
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

    let parsedMeta: ReturnType<typeof metaLeadProcessingJobMetadataSchema.safeParse>;
    try {
      const json = job.metadata ? JSON.parse(job.metadata) : null;
      parsedMeta = metaLeadProcessingJobMetadataSchema.safeParse(json);
    } catch {
      parsedMeta = metaLeadProcessingJobMetadataSchema.safeParse(null);
    }

    const incomingLeadId = parsedMeta.success
      ? parsedMeta.data.incomingLeadId
      : job.idempotencyKey;

    if (!incomingLeadId) {
      await scheduleMetaLeadProcessingRetryOrFail({
        jobId: job.id,
        lockOwnerId,
        incomingLeadId: null,
        currentMetadata: job.metadata,
        currentRetryCount: job.retryCount,
        retryable: false,
        errorCode: "META_PROCESSING_JOB_METADATA_INVALID",
        errorMessage: "Invalid meta_lead_processing job metadata.",
      });
      summary.failed += 1;
      continue;
    }

    try {
      const outcome = await processSingleStagedMetaLead({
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
          : "META_LEAD_PROCESSING_ERROR";
      const message =
        error instanceof Error ? error.message : "Unexpected error processing Meta lead.";

      if (errorCode === "META_JOB_LEASE_LOST") {
        summary.lockedOut = true;
        break;
      }

      const retryable = errorCode !== "META_INCOMING_LEAD_NOT_FOUND";
      const retryResult = await scheduleMetaLeadProcessingRetryOrFail({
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
          event: "META_LEAD_PROCESSING_JOB_ERROR",
          jobId: job.id,
          incomingLeadId,
          errorCode,
          outcome: retryResult.outcome,
          retryCount: retryResult.nextRetryCount,
        },
        "Meta lead processing job failed or scheduled for retry"
      );
    }
  }

  if (options?.triggeredByUserId && summary.claimed > 0) {
    await recordAuditLog({
      userId: options.triggeredByUserId,
      action: "meta_lead_processing.process_batch",
      entityType: "ad_sync_jobs",
      entityId: "meta_lead_processing",
      newData: summary,
    }).catch((err) => {
      logger.warn({ err }, "Failed to record audit log for Meta lead processing batch");
    });
  }

  return summary;
}
