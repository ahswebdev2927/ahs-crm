import { z } from "zod";

export const confirmImportBodySchema = z
  .object({
    /** Optional client acknowledgment flag */
    confirm: z.boolean().optional().default(true),
  })
  .optional()
  .default({ confirm: true });

export type ConfirmImportBody = z.infer<typeof confirmImportBodySchema>;

export const retryImportBodySchema = z
  .object({
    /** Optional subset of failed row IDs to retry; if omitted, all retryable failed rows are retried */
    rowIds: z.array(z.string().uuid()).max(1100).optional(),
  })
  .optional()
  .default({});

export type RetryImportBody = z.infer<typeof retryImportBodySchema>;

export const IMPORT_PROCESSING_STAGES = [
  "queued",
  "processing_rows",
  "finalizing",
  "completed",
  "failed",
] as const;

export type ImportProcessingStage = (typeof IMPORT_PROCESSING_STAGES)[number];

export interface ImportProcessingProgressMetadata {
  stage: string;
  mode?: "initial" | "retry";
  workerId?: string;
  leaseExpiresAt?: number;
  currentChunk: number;
  totalChunks: number;
  processedRows: number;
  totalProcessableRows: number;
  importedCount: number;
  duplicateCount: number;
  failedCount: number;
  retryableFailedCount: number;
  errorMessage?: string;
  errorCode?: string;
  startedAt?: number;
  completedAt?: number;
  failedAt?: number;
}
