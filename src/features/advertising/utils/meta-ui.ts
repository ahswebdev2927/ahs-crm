import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";

export const META_WORKSPACE_TABS = [
  "overview",
  "assets",
  "campaigns",
  "activity",
] as const;

export type MetaWorkspaceTab = (typeof META_WORKSPACE_TABS)[number];

export function normalizeMetaWorkspaceTab(
  value: string | null | undefined
): MetaWorkspaceTab {
  if (!value) return "overview";
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "overview" ||
    normalized === "assets" ||
    normalized === "campaigns" ||
    normalized === "activity"
  ) {
    return normalized;
  }
  return "overview";
}

/**
 * Serialized health snapshot safe for Server -> Client props and API JSON responses.
 * Date fields may arrive as Date instances (SSR) or ISO strings (JSON).
 */
export type MetaHealthState = NonNullable<
  MetaIntegrationHealthSnapshot["connection"]
>["healthState"];

export const META_JOB_TYPE_LABELS: Record<string, string> = {
  meta_lead_retrieval: "Lead Retrieval",
  meta_lead_processing: "Lead Processing",
  meta_metadata_sync: "Metadata Sync",
  meta_reconciliation: "Lead Reconciliation",
};

export function getMetaJobTypeLabel(jobType: string): string {
  return META_JOB_TYPE_LABELS[jobType] ?? jobType;
}

export function formatMetaDateTime(value: Date | string | null | undefined): string {
  if (!value) return "Never";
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

export function formatTokenCountdown(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return "—";
  }
  if (seconds <= 0) {
    return "Expired";
  }
  const days = Math.floor(seconds / 86400);
  if (days >= 1) {
    return `${days}d remaining`;
  }
  const hours = Math.floor(seconds / 3600);
  if (hours >= 1) {
    return `${hours}h remaining`;
  }
  const minutes = Math.max(1, Math.floor(seconds / 60));
  return `${minutes}m remaining`;
}

export function hasActiveMetaJobs(
  countsByType: Record<string, Record<string, number>> | null | undefined
): boolean {
  if (!countsByType) return false;
  for (const statusCounts of Object.values(countsByType)) {
    if (!statusCounts) continue;
    if ((statusCounts.pending ?? 0) > 0 || (statusCounts.running ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

export function sumMetaJobStatusCounts(
  countsByType: Record<string, Record<string, number>> | null | undefined
): { pending: number; running: number; completed: number; failed: number } {
  const totals = { pending: 0, running: 0, completed: 0, failed: 0 };
  if (!countsByType) return totals;

  for (const statusCounts of Object.values(countsByType)) {
    if (!statusCounts) continue;
    totals.pending += Number(statusCounts.pending ?? 0);
    totals.running += Number(statusCounts.running ?? 0);
    totals.completed += Number(statusCounts.completed ?? 0);
    totals.failed += Number(statusCounts.failed ?? 0);
  }
  return totals;
}
