import { z } from "zod";
import {
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_RECONCILIATION_JOB_TYPE,
  GOOGLE_SYNC_JOB_TYPE,
} from "../constants/google.constants";

export const googleSyncJobTypeEnum = z.enum([
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_LEAD_PROCESSING_JOB_TYPE,
  GOOGLE_SYNC_JOB_TYPE,
  GOOGLE_RECONCILIATION_JOB_TYPE,
]);

export type GoogleSyncJobType = z.infer<typeof googleSyncJobTypeEnum>;

export const googleAccountReconciliationCheckpointSchema = z.object({
  lastReconciledAt: z.number().int().nonnegative().optional(),
  lastSubmissionAt: z.number().int().nonnegative().optional(),
  lastFetchedCount: z.number().int().nonnegative().optional(),
  lastErrorCode: z.string().nullable().optional(),
  lastErrorOrigin: z.string().nullable().optional(),
  lastErrorAt: z.number().int().nonnegative().nullable().optional(),
});

export type GoogleAccountReconciliationCheckpoint = z.infer<
  typeof googleAccountReconciliationCheckpointSchema
>;

export const googleReconciliationJobMetadataSchema = z
  .object({
    connectionId: z.string().trim().min(1).nullable().optional(),
    accountId: z.string().trim().min(1).nullable().optional(),
    lookbackHours: z.coerce.number().int().min(1).max(168).nullable().optional(),
    source: z.enum(["cron", "manual"]).optional(),
  })
  .passthrough();

export type GoogleReconciliationJobMetadata = z.infer<
  typeof googleReconciliationJobMetadataSchema
>;

export const googleReconcileRequestSchema = z
  .object({
    ownershipType: z.enum(["ahs", "client"]).default("ahs"),
    customerId: z.string().uuid().optional(),
    lookbackHours: z.coerce.number().int().min(1).max(168).optional(),
    accountId: z.string().uuid().optional(),
    runImmediately: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.ownershipType === "client" && !val.customerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerId"],
        message: "customerId is required when ownershipType is 'client'.",
      });
    }
  });

export type GoogleReconcileRequest = z.infer<typeof googleReconcileRequestSchema>;

export const googleRetryJobsRequestSchema = z
  .object({
    mode: z.enum(["single", "bulk"]).default("single"),
    jobId: z.string().uuid().optional(),
    jobType: googleSyncJobTypeEnum.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    runImmediately: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.mode === "single" && !val.jobId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["jobId"],
        message: "jobId is required when mode is 'single'.",
      });
    }
  });

export type GoogleRetryJobsRequest = z.infer<typeof googleRetryJobsRequestSchema>;
