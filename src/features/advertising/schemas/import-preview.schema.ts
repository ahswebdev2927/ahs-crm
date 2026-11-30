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

export const ROW_DISPOSITIONS = ["import", "skip", "flag", "reject"] as const;

export type RowDisposition = (typeof ROW_DISPOSITIONS)[number];

export const rowDispositionEnum = z.enum(ROW_DISPOSITIONS);

export const PREVIEW_FILTER_DISPOSITIONS = ["all", ...ROW_DISPOSITIONS] as const;

export type PreviewFilterDisposition = (typeof PREVIEW_FILTER_DISPOSITIONS)[number];

export const previewFilterDispositionEnum = z.enum(PREVIEW_FILTER_DISPOSITIONS);

export const POSSIBLE_DUPLICATE_ACTIONS = [
  "flag_and_log_activity",
  "skip",
] as const;

export type PossibleDuplicateAction = (typeof POSSIBLE_DUPLICATE_ACTIONS)[number];

export const NON_CRITICAL_VALIDATION_ACTIONS = [
  "allow",
  "reject",
] as const;

export type NonCriticalValidationAction =
  (typeof NON_CRITICAL_VALIDATION_ACTIONS)[number];

export const importRulesSchema = z.object({
  repeatedExternalIdAction: z.literal("skip").default("skip"),
  inFileDuplicateAction: z.literal("skip").default("skip"),
  possibleDuplicateAction: z
    .enum(POSSIBLE_DUPLICATE_ACTIONS)
    .default("flag_and_log_activity"),
  nonCriticalValidationAction: z
    .enum(NON_CRITICAL_VALIDATION_ACTIONS)
    .default("allow"),
  overwriteExistingLeads: z.literal(false).default(false),
});

export type ImportRulesConfig = z.infer<typeof importRulesSchema>;

export const updateRowDispositionBodySchema = z.object({
  action: z.enum(NON_CRITICAL_VALIDATION_ACTIONS),
});

export type UpdateRowDispositionBody = z.infer<
  typeof updateRowDispositionBodySchema
>;

export const importPreviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: previewFilterStatusEnum.default("all"),
  disposition: previewFilterDispositionEnum.default("all"),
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

export interface DispositionSummary {
  willImport: number;
  willSkip: number;
  willFlag: number;
  willReject: number;
}

export interface ValidationSummary {
  validCount: number;
  warningCount: number;
  duplicateCount: number;
  invalidCount: number;
  importableCount: number;
  totalRows: number;
  validatedAt: string;
  dispositionSummary: DispositionSummary;
}
