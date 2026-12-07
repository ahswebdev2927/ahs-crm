import { z } from "zod";
import {
  META_LEAD_RETRIEVAL_BATCH_LIMIT,
  META_LEAD_RETRIEVAL_MAX_BATCH_LIMIT,
  META_LEAD_PROCESSING_BATCH_LIMIT,
  META_LEAD_PROCESSING_MAX_BATCH_LIMIT,
} from "../constants/meta.constants";

const metaIdStringSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .pipe(z.string().min(1));

export const metaGraphLeadFieldDataItemSchema = z.object({
  name: z.string().trim().min(1),
  values: z.array(z.string()).default([]),
});

export type MetaGraphLeadFieldDataItem = z.infer<typeof metaGraphLeadFieldDataItemSchema>;

/**
 * Meta Graph API response for GET /{leadgen_id} and items of GET /{form_id}/leads.
 * Extra provider fields are preserved via .passthrough() for rawPayload retention.
 */
export const metaGraphLeadResponseSchema = z
  .object({
    id: metaIdStringSchema,
    created_time: z.string().trim().min(1).optional(),
    field_data: z.array(metaGraphLeadFieldDataItemSchema).default([]),
    ad_id: metaIdStringSchema.optional(),
    ad_name: z.string().trim().optional(),
    adset_id: metaIdStringSchema.optional(),
    adset_name: z.string().trim().optional(),
    campaign_id: metaIdStringSchema.optional(),
    campaign_name: z.string().trim().optional(),
    form_id: metaIdStringSchema.optional(),
    is_organic: z.boolean().optional(),
    platform: z.string().trim().optional(),
  })
  .passthrough();

export type MetaGraphLeadResponse = z.infer<typeof metaGraphLeadResponseSchema>;

/**
 * Metadata stored on ad_sync_jobs for jobType = 'meta_lead_retrieval'.
 */
export const metaLeadRetrievalJobMetadataSchema = z
  .object({
    connectionId: z.string().trim().min(1),
    accountId: z.string().trim().min(1),
    pageId: metaIdStringSchema,
    leadgenId: metaIdStringSchema,
    formId: metaIdStringSchema.nullable().optional(),
    adId: metaIdStringSchema.nullable().optional(),
    adGroupId: metaIdStringSchema.nullable().optional(),
    createdTime: z.number().int().nonnegative().nullable().optional(),
    nextRetryAt: z.number().int().nonnegative().nullable().optional(),
    lastErrorCode: z.string().trim().nullable().optional(),
    incomingLeadId: z.string().trim().nullable().optional(),
  })
  .passthrough();

export type MetaLeadRetrievalJobMetadata = z.infer<typeof metaLeadRetrievalJobMetadataSchema>;

/**
 * Request body for POST /api/integrations/meta/leads/retrieve.
 */
export const metaLeadRetrieveRequestSchema = z
  .object({
    mode: z.enum(["process_pending", "fetch_single"]).default("process_pending"),
    leadgenId: metaIdStringSchema.optional(),
    pageExternalId: metaIdStringSchema.optional(),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .max(META_LEAD_RETRIEVAL_MAX_BATCH_LIMIT)
      .default(META_LEAD_RETRIEVAL_BATCH_LIMIT),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "fetch_single") {
      if (!data.leadgenId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["leadgenId"],
          message: "leadgenId is required when mode is 'fetch_single'.",
        });
      }
      if (!data.pageExternalId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pageExternalId"],
          message: "pageExternalId is required when mode is 'fetch_single'.",
        });
      }
    }
  });

export type MetaLeadRetrieveRequest = z.infer<typeof metaLeadRetrieveRequestSchema>;

/**
 * Query parameters for GET /api/integrations/meta/leads/incoming.
 */
export const metaIncomingLeadsQuerySchema = z.object({
  status: z
    .enum(["pending", "processed", "duplicate_detected", "failed", "quarantined"])
    .optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export type MetaIncomingLeadsQuery = z.infer<typeof metaIncomingLeadsQuerySchema>;

/**
 * Metadata stored on ad_sync_jobs for jobType = 'meta_lead_processing'.
 */
export const metaLeadProcessingJobMetadataSchema = z
  .object({
    incomingLeadId: z.string().trim().min(1),
    connectionId: z.string().trim().nullable().optional(),
    accountId: z.string().trim().nullable().optional(),
    externalLeadId: metaIdStringSchema.nullable().optional(),
    nextRetryAt: z.number().int().nonnegative().nullable().optional(),
    lastErrorCode: z.string().trim().nullable().optional(),
  })
  .passthrough();

export type MetaLeadProcessingJobMetadata = z.infer<typeof metaLeadProcessingJobMetadataSchema>;

/**
 * Request body for POST /api/integrations/meta/leads/process.
 */
export const metaLeadProcessRequestSchema = z
  .object({
    mode: z.enum(["process_pending", "process_single"]).default("process_pending"),
    incomingLeadId: z.string().trim().min(1).optional(),
    allowRetryStatuses: z.boolean().default(true),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .max(META_LEAD_PROCESSING_MAX_BATCH_LIMIT)
      .default(META_LEAD_PROCESSING_BATCH_LIMIT),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "process_single" && !data.incomingLeadId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["incomingLeadId"],
        message: "incomingLeadId is required when mode is 'process_single'.",
      });
    }
  });

export type MetaLeadProcessRequest = z.infer<typeof metaLeadProcessRequestSchema>;
