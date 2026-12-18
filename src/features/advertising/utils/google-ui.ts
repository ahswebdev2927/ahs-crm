import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import type {
  GoogleErrorCategory,
  GoogleErrorOrigin,
} from "./google-error-classifier";

export const GOOGLE_WORKSPACE_TABS = [
  "overview",
  "accounts",
  "campaigns",
  "activity",
] as const;

export type GoogleWorkspaceTab = (typeof GOOGLE_WORKSPACE_TABS)[number];

/**
 * Normalizes a URL tab query parameter into a valid Google workspace tab.
 */
export function normalizeGoogleWorkspaceTab(
  raw: string | null | undefined
): GoogleWorkspaceTab {
  if (!raw) return "overview";
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "overview" ||
    normalized === "accounts" ||
    normalized === "campaigns" ||
    normalized === "activity"
  ) {
    return normalized;
  }
  return "overview";
}

/**
 * Returns true when any Google sync, retrieval, processing, or reconciliation job is active.
 */
export function hasActiveGoogleJobs(
  health: Pick<GoogleConnectionHealthSnapshot, "jobs"> | null | undefined
): boolean {
  if (!health?.jobs) return false;
  return (
    (health.jobs.pending ?? 0) > 0 ||
    (health.jobs.running ?? 0) > 0 ||
    (health.jobs.retrying ?? 0) > 0
  );
}

export const GOOGLE_JOB_TYPE_LABELS: Record<string, string> = {
  google_metadata_sync: "Metadata Sync",
  google_lead_retrieval: "Lead Retrieval",
  google_lead_processing: "Lead Processing",
  google_reconciliation: "Lead Reconciliation",
};

/**
 * Maps internal Google sync job type identifiers to UI display labels.
 */
export function getGoogleJobTypeLabel(jobType: string): string {
  return GOOGLE_JOB_TYPE_LABELS[jobType] ?? jobType;
}

export interface GoogleErrorOriginBadgeMeta {
  originLabel: string;
  categoryLabel: string;
  severity: "destructive" | "warning" | "secondary";
  remediationHint: string;
}

/**
 * Maps classified Google vs. CRM error origins and categories to consistent UI badges and remediation hints.
 */
export function getGoogleErrorOriginBadgeMeta(
  origin: GoogleErrorOrigin | null | undefined,
  category?: GoogleErrorCategory | null
): GoogleErrorOriginBadgeMeta {
  if (origin === "google_oauth") {
    return {
      originLabel: "Google OAuth",
      categoryLabel:
        category === "consent_revoked"
          ? "Consent Revoked"
          : category === "token_expired"
            ? "Token Expired"
            : "Auth Error",
      severity: "destructive",
      remediationHint: "Reconnect Google Ads to restore OAuth consent.",
    };
  }

  if (origin === "google_api") {
    if (category === "access_level_error") {
      return {
        originLabel: "Google Ads API",
        categoryLabel: "Access Level",
        severity: "destructive",
        remediationHint:
          "Check Google Cloud project Google Ads API access level (Test vs. Explorer/Basic).",
      };
    }
    if (category === "permission_denied") {
      return {
        originLabel: "Google Ads API",
        categoryLabel: "Permission Denied",
        severity: "destructive",
        remediationHint:
          "Verify MCC and child account permissions in Google Ads.",
      };
    }
    if (category === "rate_limited") {
      return {
        originLabel: "Google Ads API",
        categoryLabel: "Rate Limited",
        severity: "warning",
        remediationHint:
          "Google Ads API quota reached; retries will resume automatically after cooldown.",
      };
    }
    return {
      originLabel: "Google Ads API",
      categoryLabel:
        category === "transient_api" ? "Transient Error" : "API Error",
      severity: "warning",
      remediationHint:
        "Temporary Google Ads API failure; retry the job or run manual reconciliation.",
    };
  }

  if (origin === "crm_processing") {
    return {
      originLabel: "CRM Processing",
      categoryLabel: "Lead Intake Error",
      severity: "warning",
      remediationHint:
        "Google submission was retrieved; retry the CRM lead processing job.",
    };
  }

  if (origin === "validation") {
    return {
      originLabel: "Validation",
      categoryLabel: "Payload Error",
      severity: "secondary",
      remediationHint:
        "Inspect the incoming lead payload and retry after resolving validation issues.",
    };
  }

  return {
    originLabel: "System",
    categoryLabel: "Unknown Error",
    severity: "secondary",
    remediationHint:
      "Review recent sync logs and retry the affected job or run reconciliation.",
  };
}

/**
 * Formats a Date, ISO string, or epoch millisecond timestamp using en-IN locale.
 */
export function formatGoogleDateTime(
  value: Date | string | number | null | undefined
): string {
  if (value === null || value === undefined || value === "") return "Never";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Formats remaining OAuth token lifetime in seconds into a concise countdown string.
 */
export function formatGoogleTokenCountdown(
  expiresInSeconds: number | null | undefined
): string {
  if (
    expiresInSeconds === null ||
    expiresInSeconds === undefined ||
    !Number.isFinite(expiresInSeconds)
  ) {
    return "—";
  }
  if (expiresInSeconds <= 0) {
    return "Expired";
  }
  const days = Math.floor(expiresInSeconds / 86400);
  if (days >= 1) {
    return `${days}d remaining`;
  }
  const hours = Math.floor(expiresInSeconds / 3600);
  if (hours >= 1) {
    return `${hours}h remaining`;
  }
  const minutes = Math.max(1, Math.floor(expiresInSeconds / 60));
  return `${minutes}m remaining`;
}
