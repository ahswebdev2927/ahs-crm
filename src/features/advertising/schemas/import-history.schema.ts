import { z } from "zod";
import { IMPORT_BATCH_STATUS } from "../constants";
import type { ColumnMappingConfig } from "./column-mapping.schema";
import type {
  ImportRulesConfig,
  RowDisposition,
  RowValidationIssue,
  RowValidationStatus,
  ValidationSummary,
} from "./import-preview.schema";
import type { ImportProcessingProgressMetadata } from "./import-processing.schema";

export const batchIdParamSchema = z.string().uuid("Invalid import batch ID.");

export const IMPORT_HISTORY_STATUS_VALUES = [
  IMPORT_BATCH_STATUS.DRAFT,
  IMPORT_BATCH_STATUS.STAGING,
  IMPORT_BATCH_STATUS.STAGED,
  IMPORT_BATCH_STATUS.PROCESSING,
  IMPORT_BATCH_STATUS.COMPLETED,
  IMPORT_BATCH_STATUS.CANCELLED,
  IMPORT_BATCH_STATUS.FAILED,
] as const;

export const importHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  status: z.enum(IMPORT_HISTORY_STATUS_VALUES).optional(),
  search: z.string().trim().max(100).optional(),
});

export type ImportHistoryQuery = z.infer<typeof importHistoryQuerySchema>;

export const IMPORT_ROW_INSPECTION_FILTERS = [
  "all",
  "imported",
  "duplicate",
  "invalid",
  "failed",
] as const;

export type ImportRowInspectionFilter = (typeof IMPORT_ROW_INSPECTION_FILTERS)[number];

export const importBatchRowsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  filter: z.enum(IMPORT_ROW_INSPECTION_FILTERS).default("all"),
  search: z.string().trim().max(100).optional(),
});

export type ImportBatchRowsQuery = z.infer<typeof importBatchRowsQuerySchema>;

export interface ImportHistoryItem {
  id: string;
  fileName: string;
  fileSize: number;
  selectedSheet: string | null;
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  runtimeFailedCount: number;
  failedCount: number;
  status: string;
  createdById: string;
  creatorName: string | null;
  creatorEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ImportBatchDetail extends ImportHistoryItem {
  headerRowNumber: number | null;
  columnMapping: ColumnMappingConfig | null;
  importRules: ImportRulesConfig | null;
  validationSummary: ValidationSummary | null;
  progressMetadata: ImportProcessingProgressMetadata | null;
  validatedAt: Date | null;
  retryableFailedCount: number;
}

export interface ImportRowInspectionItem {
  id: string;
  sheetName: string;
  rowNumber: number;
  rawData: Record<string, string>;
  status: string;
  validationStatus: RowValidationStatus | null;
  disposition: RowDisposition | null;
  validationErrors: RowValidationIssue[];
  errorMessage: string | null;
  crmLeadId: string | null;
  createdAt: Date;
}
