import { z } from "zod";
import {
  GOOGLE_LEAD_PROCESSING_BATCH_LIMIT,
  GOOGLE_LEAD_PROCESSING_MAX_BATCH_LIMIT,
  GOOGLE_LEAD_RETRIEVAL_BATCH_LIMIT,
  GOOGLE_LEAD_RETRIEVAL_MAX_BATCH_LIMIT,
} from "../constants/google.constants";
import { incomingLeadStatusEnum } from "./advertising.schema";
import { extractGoogleNumericId } from "./google-sync.schema";

function readSnakeOrCamel<T>(
  obj: Record<string, unknown>,
  camelKey: string,
  snakeKey: string
): T | undefined {
  if (obj[camelKey] !== undefined) return obj[camelKey] as T;
  return obj[snakeKey] as T | undefined;
}

function readOptionalTrimmedString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractGoogleAdIdFromResource(raw: unknown): string | null {
  const str = readOptionalTrimmedString(raw);
  if (!str) return null;
  if (/^\d+$/.test(str)) return str;
  const tildeMatch = str.match(/~(\d+)$/);
  if (tildeMatch) return tildeMatch[1];
  return extractGoogleNumericId(str);
}

const googleIdStringSchema = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val < 0 || !Number.isInteger(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Numeric identifier must be a non-negative integer.",
        });
        return z.NEVER;
      }
      return String(val);
    }
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Identifier must be a non-empty string.",
      });
      return z.NEVER;
    }
    return trimmed;
  });

/**
 * Validates Google Lead Form submission IDs used in GAQL equality filters,
 * rejecting whitespace, quotes, backslashes, or control characters.
 */
export const googleLeadIdSchema = z
  .string()
  .trim()
  .min(1, "leadId is required.")
  .max(256, "leadId is too long.")
  .regex(
    /^[A-Za-z0-9_.:/+=-]+$/,
    "leadId contains unsupported characters."
  );

export interface NormalizedGoogleLeadSubmissionField {
  fieldType: string;
  fieldValue: string;
}

export interface NormalizedGoogleCustomLeadSubmissionField {
  questionText: string;
  fieldValue: string;
}

export interface NormalizedGoogleLeadSubmission {
  id: string;
  resourceName: string;
  formId: string | null;
  campaignId: string | null;
  adGroupId: string | null;
  adId: string | null;
  gclid: string | null;
  submissionDateTime: string | null;
  fields: NormalizedGoogleLeadSubmissionField[];
  customFields: NormalizedGoogleCustomLeadSubmissionField[];
}

export const googleLeadSubmissionFieldSchema = z
  .record(z.unknown())
  .transform((raw): NormalizedGoogleLeadSubmissionField | null => {
    const fieldType = readOptionalTrimmedString(
      readSnakeOrCamel(raw, "fieldType", "field_type")
    );
    const rawValue = readSnakeOrCamel(raw, "fieldValue", "field_value");
    const fieldValue =
      rawValue === undefined || rawValue === null
        ? null
        : String(rawValue).trim();

    if (!fieldType || !fieldValue) return null;
    return { fieldType: fieldType.toUpperCase(), fieldValue };
  });

export const googleCustomLeadSubmissionFieldSchema = z
  .record(z.unknown())
  .transform((raw): NormalizedGoogleCustomLeadSubmissionField | null => {
    const questionText = readOptionalTrimmedString(
      readSnakeOrCamel(raw, "questionText", "question_text")
    );
    const rawValue = readSnakeOrCamel(raw, "fieldValue", "field_value");
    const fieldValue =
      rawValue === undefined || rawValue === null
        ? null
        : String(rawValue).trim();

    if (!questionText || !fieldValue) return null;
    return { questionText, fieldValue };
  });

/**
 * GAQL search row schema for `lead_form_submission_data` (camelCase or snake_case).
 */
export const googleLeadFormSubmissionRowSchema = z
  .object({
    leadFormSubmissionData: z.record(z.unknown()).optional(),
    lead_form_submission_data: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleLeadSubmission => {
    const data = row.leadFormSubmissionData ?? row.lead_form_submission_data;
    if (!data) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing leadFormSubmissionData in GAQL row.",
      });
      return z.NEVER;
    }

    const resourceName =
      readOptionalTrimmedString(
        readSnakeOrCamel(data, "resourceName", "resource_name")
      ) ?? "";
    const id =
      readOptionalTrimmedString(data.id) ??
      (resourceName.includes("/") ? resourceName.split("/").pop() ?? null : null);

    if (!id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing or invalid lead_form_submission_data.id in GAQL row.",
      });
      return z.NEVER;
    }

    const rawFields =
      readSnakeOrCamel<unknown[]>(
        data,
        "leadFormSubmissionFields",
        "lead_form_submission_fields"
      ) ?? [];
    const fields: NormalizedGoogleLeadSubmissionField[] = [];
    for (const item of Array.isArray(rawFields) ? rawFields : []) {
      const parsed = googleLeadSubmissionFieldSchema.safeParse(item);
      if (parsed.success && parsed.data) {
        fields.push(parsed.data);
      }
    }

    const rawCustomFields =
      readSnakeOrCamel<unknown[]>(
        data,
        "customLeadFormSubmissionFields",
        "custom_lead_form_submission_fields"
      ) ?? [];
    const customFields: NormalizedGoogleCustomLeadSubmissionField[] = [];
    for (const item of Array.isArray(rawCustomFields) ? rawCustomFields : []) {
      const parsed = googleCustomLeadSubmissionFieldSchema.safeParse(item);
      if (parsed.success && parsed.data) {
        customFields.push(parsed.data);
      }
    }

    return {
      id,
      resourceName: resourceName || `customers/0/leadFormSubmissionData/${id}`,
      formId: extractGoogleNumericId(data.asset),
      campaignId: extractGoogleNumericId(data.campaign),
      adGroupId: extractGoogleNumericId(
        readSnakeOrCamel(data, "adGroup", "ad_group")
      ),
      adId: extractGoogleAdIdFromResource(
        readSnakeOrCamel(data, "adGroupAd", "ad_group_ad")
      ),
      gclid: readOptionalTrimmedString(data.gclid),
      submissionDateTime: readOptionalTrimmedString(
        readSnakeOrCamel(data, "submissionDateTime", "submission_date_time")
      ),
      fields,
      customFields,
    };
  });

/**
 * Metadata stored on `ad_sync_jobs` for `jobType = 'google_lead_retrieval'`.
 */
export const googleLeadRetrievalJobMetadataSchema = z
  .object({
    connectionId: z.string().trim().min(1).nullable().optional(),
    accountId: z.string().trim().min(1).nullable().optional(),
    internalFormId: z.string().trim().min(1).nullable().optional(),
    internalCampaignId: z.string().trim().min(1).nullable().optional(),
    externalLeadId: googleLeadIdSchema,
    formId: googleIdStringSchema.nullable().optional(),
    campaignId: googleIdStringSchema.nullable().optional(),
    adGroupId: googleIdStringSchema.nullable().optional(),
    creativeId: googleIdStringSchema.nullable().optional(),
    gclId: z.string().trim().min(1).nullable().optional(),
    apiVersion: z.string().trim().min(1).nullable().optional(),
    userColumnDataCount: z.number().int().nonnegative().optional(),
    receivedAt: z.string().trim().min(1).nullable().optional(),
    nextRetryAt: z.number().int().nonnegative().nullable().optional(),
    lastErrorCode: z.string().trim().nullable().optional(),
    incomingLeadId: z.string().trim().nullable().optional(),
    retrievalSource: z.enum(["google_ads_api", "webhook_fallback"]).optional(),
  })
  .passthrough();

export type GoogleLeadRetrievalJobMetadata = z.infer<
  typeof googleLeadRetrievalJobMetadataSchema
>;

/**
 * Request body for `POST /api/integrations/google/leads/retrieve`.
 */
export const googleLeadRetrieveRequestSchema = z
  .object({
    mode: z.enum(["process_pending", "fetch_single"]).default("process_pending"),
    leadId: googleLeadIdSchema.optional(),
    accountId: z.string().trim().min(1).optional(),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .max(GOOGLE_LEAD_RETRIEVAL_MAX_BATCH_LIMIT)
      .default(GOOGLE_LEAD_RETRIEVAL_BATCH_LIMIT),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "fetch_single") {
      if (!data.leadId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["leadId"],
          message: "leadId is required when mode is 'fetch_single'.",
        });
      }
      if (!data.accountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["accountId"],
          message: "accountId is required when mode is 'fetch_single'.",
        });
      }
    }
  });

export type GoogleLeadRetrieveRequest = z.infer<
  typeof googleLeadRetrieveRequestSchema
>;

/**
 * Query parameters for `GET /api/integrations/google/leads/incoming`.
 */
export const googleIncomingLeadsQuerySchema = z.object({
  status: incomingLeadStatusEnum.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export type GoogleIncomingLeadsQuery = z.infer<
  typeof googleIncomingLeadsQuerySchema
>;

/**
 * Metadata stored on `ad_sync_jobs` for `jobType = 'google_lead_processing'`.
 */
export const googleLeadProcessingJobMetadataSchema = z
  .object({
    incomingLeadId: z.string().trim().min(1),
    externalLeadId: z.string().trim().min(1).nullable().optional(),
    connectionId: z.string().trim().min(1).nullable().optional(),
    accountId: z.string().trim().min(1).nullable().optional(),
    internalCampaignId: z.string().trim().min(1).nullable().optional(),
    internalFormId: z.string().trim().min(1).nullable().optional(),
    nextRetryAt: z.number().int().nonnegative().nullable().optional(),
    lastErrorCode: z.string().trim().nullable().optional(),
  })
  .passthrough();

export type GoogleLeadProcessingJobMetadata = z.infer<
  typeof googleLeadProcessingJobMetadataSchema
>;

/**
 * Request body for `POST /api/integrations/google/leads/process`.
 */
export const googleLeadProcessRequestSchema = z
  .object({
    mode: z.enum(["process_pending", "process_single"]).default("process_pending"),
    incomingLeadId: z.string().trim().min(1).optional(),
    allowRetryStatuses: z.boolean().default(true),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .max(GOOGLE_LEAD_PROCESSING_MAX_BATCH_LIMIT)
      .default(GOOGLE_LEAD_PROCESSING_BATCH_LIMIT),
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

export type GoogleLeadProcessRequest = z.infer<
  typeof googleLeadProcessRequestSchema
>;
