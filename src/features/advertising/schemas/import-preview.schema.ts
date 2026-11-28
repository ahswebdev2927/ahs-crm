import { z } from "zod";

export const ROW_VALIDATION_STATUSES = [
  "valid",
  "warning",
  "duplicate",
  "invalid",
] as const;

export type RowValidationStatus = (typeof ROW_VALIDATION_STATUSES)[number];

export const rowValidationStatusEnum = z.enum(ROW_VALIDATION_STATUSES);

export const PREVIEW_FILTER_STATUSES = [
  "all",
  ...ROW_VALIDATION_STATUSES,
] as const;

export type PreviewFilterStatus = (typeof PREVIEW_FILTER_STATUSES)[number];

export const previewFilterStatusEnum = z.enum(PREVIEW_FILTER_STATUSES);

export const importPreviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: previewFilterStatusEnum.default("all"),
  search: z.string().trim().max(150).optional().default(""),
});

export type ImportPreviewQuery = z.infer<typeof importPreviewQuerySchema>;

export const validateBatchBodySchema = z.object({
  force: z.boolean().optional().default(false),
});

export type ValidateBatchBody = z.infer<typeof validateBatchBodySchema>;

export interface RowValidationIssue {
  code: string;
  field: string;
  severity: "error" | "warning" | "duplicate";
  message: string;
  originalValue?: string | null;
  metadata?: {
    duplicateSource?: "in_file" | "crm_lead" | "incoming_lead";
    matchedField?: "phone" | "email" | "externalLeadId";
    firstRowNumber?: number;
    existingLeadId?: string | null;
    existingLeadName?: string | null;
    campaignId?: string | null;
    hasActiveAssignment?: boolean;
  };
}

export interface ValidationSummary {
  validCount: number;
  warningCount: number;
  duplicateCount: number;
  invalidCount: number;
  importableCount: number;
  totalRows: number;
  validatedAt: string;
}
