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
