import { z } from "zod";
import {
  META_LEAD_PROCESSING_JOB_TYPE,
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_RECONCILIATION_JOB_TYPE,
  META_SYNC_JOB_TYPE,
} from "../constants/meta.constants";

export const metaSyncJobTypeEnum = z.enum([
  META_LEAD_RETRIEVAL_JOB_TYPE,
  META_LEAD_PROCESSING_JOB_TYPE,
  META_SYNC_JOB_TYPE,
  META_RECONCILIATION_JOB_TYPE,
]);

export type MetaSyncJobType = z.infer<typeof metaSyncJobTypeEnum>;

export const metaTruncatedBackfillSchema = z.object({
  targetHighWaterMs: z.number().int().nonnegative(),
  windowUntilMs: z.number().int().nonnegative().optional(),
  afterCursor: z.string().trim().min(1).nullable().optional(),
});

export const metaFormReconciliationCheckpointSchema = z.object({
  lastReconciledAt: z.number().int().nonnegative().optional(),
  lastLeadCreatedTime: z.number().int().nonnegative().optional(),
  lastFetchedCount: z.number().int().nonnegative().optional(),
  lastErrorCode: z.string().nullable().optional(),
  lastErrorAt: z.number().int().nonnegative().nullable().optional(),
  truncatedBackfill: metaTruncatedBackfillSchema.nullable().optional(),
});

export const metaReconciliationJobMetadataSchema = z
  .object({
    connectionId: z.string().trim().min(1).nullable().optional(),
    lookbackHours: z.coerce.number().int().min(1).max(168).nullable().optional(),
    formId: z.string().trim().min(1).nullable().optional(),
    source: z.enum(["cron", "manual"]).optional(),
  })
  .passthrough();

export type MetaReconciliationJobMetadata = z.infer<
  typeof metaReconciliationJobMetadataSchema
>;

export type MetaFormReconciliationCheckpoint = z.infer<
  typeof metaFormReconciliationCheckpointSchema
>;

export const metaRetryJobsRequestSchema = z
  .object({
    mode: z.enum(["single", "bulk"]).default("single"),
    jobId: z.string().uuid().optional(),
    jobType: metaSyncJobTypeEnum.optional(),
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

export type MetaRetryJobsRequest = z.infer<typeof metaRetryJobsRequestSchema>;

export const metaReconcileRequestSchema = z
  .object({
    ownershipType: z.enum(["ahs", "client"]).default("ahs"),
    customerId: z.string().uuid().optional(),
    lookbackHours: z.coerce.number().int().min(1).max(168).optional(),
    formId: z.string().uuid().optional(),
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

export type MetaReconcileRequest = z.infer<typeof metaReconcileRequestSchema>;

export const metaHealthQuerySchema = z
  .object({
    ownershipType: z.enum(["ahs", "client"]).default("ahs"),
    customerId: z.string().uuid().optional(),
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

export type MetaHealthQuery = z.infer<typeof metaHealthQuerySchema>;
