/**
 * Constants for AHS CRM V2 - Advertising & Lead Acquisition
 */

export const ADVERTISING_PERMISSIONS = {
  VIEW: "advertising:view",
  MANAGE: "advertising:manage",
  IMPORT: "advertising:import",
  ASSIGN: "advertising:assign",
} as const;

export const SUPPORTED_AD_PLATFORMS = ["meta", "google", "csv", "excel"] as const;

export const DEFAULT_PIPELINE_STAGE_ID = 1; // "New Lead" stage in AHS CRM
export const DEFAULT_PIPELINE_STAGE_CODE = "new";

export const INTAKE_PAGINATION_DEFAULTS = {
  PAGE: 1,
  LIMIT: 20,
  MAX_LIMIT: 100,
} as const;

export const SYNC_JOB_CONFIG = {
  MAX_RETRIES: 3,
  BACKOFF_BASE_MS: 5000,
  TIMEOUT_MS: 30000,
} as const;

export const INTAKE_ERROR_CODES = {
  VALIDATION_FAILED: "AD_INTAKE_VALIDATION_FAILED",
  DUPLICATE_EXTERNAL_ID: "AD_INTAKE_DUPLICATE_EXTERNAL_ID",
  CREATOR_NOT_FOUND: "AD_INTAKE_CREATOR_NOT_FOUND",
  ASSIGNMENT_FAILED: "AD_INTAKE_ASSIGNMENT_FAILED",
  LEAD_CREATION_FAILED: "AD_INTAKE_LEAD_CREATION_FAILED",
  TOKEN_EXPIRED: "AD_PLATFORM_TOKEN_EXPIRED",
} as const;

export const FILE_UPLOAD_CONFIG = {
  MAX_FILE_SIZE_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_ROW_COUNT: 1100, // Maximum usable data rows across workbook
  MIN_ROW_COUNT: 1, // Must contain at least 1 usable data row
  MAX_STAGING_CHUNKS: 5,
  MAX_ROWS_PER_CHUNK: 220,
  POLLING_INTERVAL_MS: 1000, // 1-second polling interval
  STALE_STAGING_THRESHOLD_MS: 5 * 60 * 1000, // 5 minutes
  STALE_DRAFT_THRESHOLD_MS: 24 * 60 * 60 * 1000, // 24 hours
  ALLOWED_EXTENSIONS: [".csv", ".xlsx"] as const,
  ALLOWED_MIME_TYPES: [
    "text/csv",
    "text/plain",
    "application/csv",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ] as const,
  MAGIC_BYTES: {
    XLSX: [0x50, 0x4b, 0x03, 0x04],
  },
  MAX_DECOMPRESSED_SIZE_BYTES: 25 * 1024 * 1024, // 25 MB
  MAX_ZIP_ENTRIES: 100,
  MAX_WORKSHEETS: 10,
  MAX_TOTAL_CELLS: 50000,
  MAX_DECOMPRESSED_RATIO: 50,
  REQUIRED_XLSX_ENTRIES: ["[Content_Types].xml", "xl/workbook.xml"] as const,
} as const;

export const IMPORT_BATCH_STATUS = {
  DRAFT: "draft",
  STAGING: "staging",
  STAGED: "staged",
  PROCESSING: "processing",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED: "failed",
} as const;

export const IMPORT_ROW_STATUS = {
  STAGED: "staged",
  PENDING: "pending",
  IMPORTED: "imported",
  DUPLICATE: "duplicate",
  FAILED: "failed",
} as const;

export const IMPORT_PROCESSING_CONFIG = {
  CHUNK_SIZE: 25,
  STALE_PROCESSING_THRESHOLD_MS: 10 * 60 * 1000, // 10 minutes
  WORKER_LEASE_MS: 30 * 1000, // 30 seconds
  STALE_RECOVERY_BATCH_LIMIT: 5,
  POLLING_INTERVAL_MS: 1000,
} as const;

