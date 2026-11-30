"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Loader2,
  RefreshCw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import type {
  ImportRulesConfig,
  NonCriticalValidationAction,
  PossibleDuplicateAction,
  PreviewFilterDisposition,
  PreviewFilterStatus,
  RowDisposition,
  RowValidationIssue,
  RowValidationStatus,
  ValidationSummary,
} from "../schemas/import-preview.schema";
import type { MappedRowPayload } from "../services/column-mapping.service";

interface PreviewRowItem {
  id: string;
  rowNumber: number;
  sheetName: string;
  validationStatus: RowValidationStatus | null;
  disposition: RowDisposition;
  mapped: MappedRowPayload;
  issues: RowValidationIssue[];
}

interface PreviewResponseData {
  batch: {
    id: string;
    fileName: string;
    selectedSheet: string | null;
    totalRows: number;
    status: string;
    validatedAt: string | null;
  };
  importRules: ImportRulesConfig;
  validationSummary: ValidationSummary | null;
  rows: PreviewRowItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

interface RowInspectionData {
  id: string;
  batchId: string;
  rowNumber: number;
  sheetName: string;
  validationStatus: RowValidationStatus | null;
  disposition: RowDisposition;
  validatedAt: string | null;
  rawData: Record<string, string>;
  mapped: MappedRowPayload | null;
  issues: RowValidationIssue[];
}

interface ValidationPreviewStepProps {
  batchId: string;
  onEditMapping: () => void;
  onCancelBatch: () => void;
  isCancelling: boolean;
  onProceedToImport: (payload: {
    summary: ValidationSummary;
    importRules: ImportRulesConfig;
  }) => void;
}

const STATUS_BADGE_STYLES: Record<
  RowValidationStatus,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  valid: {
    label: "Valid",
    className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
    icon: CheckCircle2,
  },
  warning: {
    label: "Warning",
    className: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
    icon: AlertTriangle,
  },
  duplicate: {
    label: "Duplicate",
    className: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
    icon: Copy,
  },
  invalid: {
    label: "Invalid",
    className: "bg-destructive/10 text-destructive border-destructive/20",
    icon: XCircle,
  },
};

function StatusBadge({ status }: { status: RowValidationStatus | null }) {
  if (!status) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border border-border bg-muted text-muted-foreground">
        Pending
      </span>
    );
  }
  const config = STATUS_BADGE_STYLES[status];
  const Icon = config.icon;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${config.className}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{config.label}</span>
    </span>
  );
}

const DISPOSITION_BADGE_STYLES: Record<
  RowDisposition,
  { label: string; className: string }
> = {
  import: {
    label: "Will Import",
    className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  },
  flag: {
    label: "Flagged",
    className: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  },
  skip: {
    label: "Will Skip",
    className: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  },
  reject: {
    label: "Will Reject",
    className: "bg-destructive/10 text-destructive border-destructive/20",
  },
};

function DispositionBadge({ disposition }: { disposition: RowDisposition }) {
  const config = DISPOSITION_BADGE_STYLES[disposition];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${config.className}`}
    >
      {config.label}
    </span>
  );
}

export function ValidationPreviewStep({
  batchId,
  onEditMapping,
  onCancelBatch,
  isCancelling,
  onProceedToImport,
}: ValidationPreviewStepProps) {
  const [isValidating, setIsValidating] = React.useState(true);
  const [isLoadingPage, setIsLoadingPage] = React.useState(false);
  const [isUpdatingRules, setIsUpdatingRules] = React.useState(false);
  const [updatingRowId, setUpdatingRowId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const [statusFilter, setStatusFilter] = React.useState<PreviewFilterStatus>("all");
  const [dispositionFilter, setDispositionFilter] =
    React.useState<PreviewFilterDisposition>("all");
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [page, setPage] = React.useState(1);

  const [previewData, setPreviewData] = React.useState<PreviewResponseData | null>(null);

  const [inspectedRow, setInspectedRow] = React.useState<RowInspectionData | null>(null);
  const [isInspecting, setIsInspecting] = React.useState(false);
  const [inspectError, setInspectError] = React.useState<string | null>(null);

  // Debounce search input
  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadPreviewPage = React.useCallback(
    async (
      targetPage: number,
      targetStatus: PreviewFilterStatus,
      targetDisposition: PreviewFilterDisposition,
      targetSearch: string,
      signal?: AbortSignal
    ) => {
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          limit: "25",
          status: targetStatus,
          disposition: targetDisposition,
        });
        if (targetSearch) params.set("search", targetSearch);

        const res = await fetch(
          `/api/advertising/import/batches/${batchId}/preview?${params.toString()}`,
          { signal }
        );
        const json = await res.json();
        if (!res.ok || !json.status) {
          throw new Error(json.message || "Failed to load validation preview.");
        }
        setPreviewData(json.data as PreviewResponseData);
        setError(null);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load validation preview.");
      } finally {
        setIsLoadingPage(false);
      }
    },
    [batchId]
  );

  // Run or load persisted validation snapshot on mount
  React.useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function initValidationAndPreview() {
      try {
        const res = await fetch(`/api/advertising/import/batches/${batchId}/validate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: false }),
          signal: controller.signal,
        });
        const json = await res.json();
        if (!res.ok || !json.status) {
          throw new Error(json.message || "Failed to validate import batch.");
        }
        if (!active) return;
        setIsValidating(false);
        setIsLoadingPage(true);
        await loadPreviewPage(1, "all", "all", "", controller.signal);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to validate import batch.");
          setIsValidating(false);
        }
      }
    }

    initValidationAndPreview();

    return () => {
      active = false;
      controller.abort();
    };
  }, [batchId, loadPreviewPage]);

  const handleManualRevalidate = async () => {
    setIsValidating(true);
    setError(null);
    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      const json = await res.json();
      if (!res.ok || !json.status) {
        throw new Error(json.message || "Failed to validate import batch.");
      }
      setIsValidating(false);
      setIsLoadingPage(true);
      setPage(1);
      await loadPreviewPage(1, statusFilter, dispositionFilter, debouncedSearch);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to validate import batch.");
      setIsValidating(false);
    }
  };

  const handleUpdateImportRules = async (
    patch: Partial<ImportRulesConfig>
  ) => {
    if (!previewData) return;
    setIsUpdatingRules(true);
    setError(null);
    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/rules`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...previewData.importRules,
          ...patch,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.status) {
        throw new Error(json.message || "Failed to update import rules.");
      }
      setIsLoadingPage(true);
      await loadPreviewPage(page, statusFilter, dispositionFilter, debouncedSearch);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update import rules.");
    } finally {
      setIsUpdatingRules(false);
    }
  };

  const handleToggleRowDisposition = async (
    rowId: string,
    action: NonCriticalValidationAction
  ) => {
    setUpdatingRowId(rowId);
    setError(null);
    try {
      const res = await fetch(
        `/api/advertising/import/batches/${batchId}/rows/${rowId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json.status) {
        throw new Error(json.message || "Failed to update row action.");
      }
      await loadPreviewPage(page, statusFilter, dispositionFilter, debouncedSearch);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update row action.");
    } finally {
      setUpdatingRowId(null);
    }
  };

  // Refetch preview page when filter/search/page changes (after initial validation completes)
  const isFirstRenderRef = React.useRef(true);
  React.useEffect(() => {
    if (isValidating) return;
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        setIsLoadingPage(true);
        loadPreviewPage(
          page,
          statusFilter,
          dispositionFilter,
          debouncedSearch,
          controller.signal
        );
      }
    });
    return () => controller.abort();
  }, [page, statusFilter, dispositionFilter, debouncedSearch, isValidating, loadPreviewPage]);

  const handleOpenInspect = async (rowId: string) => {
    setIsInspecting(true);
    setInspectError(null);
    setInspectedRow(null);
    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/rows/${rowId}`);
      const json = await res.json();
      if (!res.ok || !json.status) {
        throw new Error(json.message || "Failed to load row details.");
      }
      setInspectedRow(json.data as RowInspectionData);
    } catch (err: unknown) {
      setInspectError(err instanceof Error ? err.message : "Failed to load row details.");
    } finally {
      setIsInspecting(false);
    }
  };

  if (isValidating) {
    return (
      <div className="border border-border rounded-xl bg-card p-8 flex flex-col items-center justify-center gap-3 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <div className="space-y-1">
          <p className="text-sm font-semibold text-foreground">Validating Staged Rows</p>
          <p className="text-xs text-muted-foreground">
            Checking required fields, normalizing contacts, verifying campaigns, and detecting duplicates...
          </p>
        </div>
      </div>
    );
  }

  if (error && !previewData) {
    return (
      <div className="border border-destructive/30 rounded-xl bg-destructive/5 p-6 space-y-4">
        <div className="flex items-start gap-3">
          <XCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Validation Preview Unavailable</h3>
            <p className="text-xs text-muted-foreground">{error}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onEditMapping}
            className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-foreground transition-colors"
          >
            Back to Column Mapping
          </button>
          <button
            type="button"
            onClick={handleManualRevalidate}
            className="px-3.5 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors"
          >
            Retry Validation
          </button>
        </div>
      </div>
    );
  }

  const summary = previewData?.validationSummary;
  const importRules = previewData?.importRules;
  const dispositionSummary = summary?.dispositionSummary;
  const rows = previewData?.rows ?? [];
  const pagination = previewData?.pagination ?? { page: 1, limit: 25, total: 0, totalPages: 1 };

  const dispositionCards: Array<{
    key: RowDisposition;
    label: string;
    count: number;
    hint: string;
    tone: string;
  }> = [
    {
      key: "import",
      label: "Will Import",
      count: dispositionSummary?.willImport ?? summary?.importableCount ?? 0,
      hint: "New CRM leads",
      tone: "border-emerald-500/25 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300",
    },
    {
      key: "flag",
      label: "Flagged",
      count: dispositionSummary?.willFlag ?? 0,
      hint: "Possible CRM duplicates",
      tone: "border-amber-500/25 bg-amber-500/5 text-amber-700 dark:text-amber-300",
    },
    {
      key: "skip",
      label: "Will Skip",
      count: dispositionSummary?.willSkip ?? 0,
      hint: "Repeated ID / in-file dup",
      tone: "border-sky-500/25 bg-sky-500/5 text-sky-700 dark:text-sky-300",
    },
    {
      key: "reject",
      label: "Will Reject",
      count: dispositionSummary?.willReject ?? summary?.invalidCount ?? 0,
      hint: "Validation errors",
      tone: "border-destructive/25 bg-destructive/5 text-destructive",
    },
  ];

  const filterTabs: Array<{ key: PreviewFilterStatus; label: string; count: number }> = [
    { key: "all", label: "All Rows", count: summary?.totalRows ?? 0 },
    { key: "valid", label: "Valid", count: summary?.validCount ?? 0 },
    { key: "warning", label: "Warning", count: summary?.warningCount ?? 0 },
    { key: "duplicate", label: "Duplicate", count: summary?.duplicateCount ?? 0 },
    { key: "invalid", label: "Invalid", count: summary?.invalidCount ?? 0 },
  ];

  return (
    <div className="border border-border rounded-xl bg-card p-5 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Data Validation & Preview</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {previewData?.batch.fileName} • {dispositionSummary?.willImport ?? summary?.importableCount ?? 0} to import,{" "}
            {dispositionSummary?.willFlag ?? 0} flagged, {dispositionSummary?.willSkip ?? 0} skipped,{" "}
            {dispositionSummary?.willReject ?? summary?.invalidCount ?? 0} rejected.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleManualRevalidate}
            disabled={isValidating || isLoadingPage || isUpdatingRules}
            className="px-3 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Re-validate</span>
          </button>
          <button
            type="button"
            onClick={onEditMapping}
            className="px-3 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-foreground transition-colors flex items-center gap-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Edit Mapping</span>
          </button>
        </div>
      </div>

      {/* 4-Way Disposition Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {dispositionCards.map((card) => {
          const isSelected = dispositionFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                setDispositionFilter((prev) => (prev === card.key ? "all" : card.key));
                setPage(1);
              }}
              className={`text-left rounded-lg border p-3 transition-all ${card.tone} ${
                isSelected ? "ring-2 ring-primary ring-offset-1" : "hover:opacity-90"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium">{card.label}</span>
                <span className="text-base font-bold font-mono">{card.count}</span>
              </div>
              <p className="text-[11px] opacity-80 mt-0.5">{card.hint}</p>
            </button>
          );
        })}
      </div>

      {/* Import Rules Policy Bar */}
      {importRules && (
        <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-foreground">Duplicate & Import Rules</p>
              <p className="text-[11px] text-muted-foreground">
                Existing CRM leads are never overwritten during spreadsheet imports.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="px-2 py-0.5 rounded border border-border bg-background text-muted-foreground">
                Name & Phone Errors: <strong className="text-destructive">Always Reject</strong>
              </span>
              <span className="px-2 py-0.5 rounded border border-border bg-background text-muted-foreground">
                Repeated External ID: <strong className="text-foreground">Skip</strong>
              </span>
              <span className="px-2 py-0.5 rounded border border-border bg-background text-muted-foreground">
                In-File Duplicates: <strong className="text-foreground">Skip</strong>
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-border/60">
            <label
              htmlFor="possible-duplicate-action"
              className="text-xs text-foreground font-medium"
            >
              When phone or email matches an existing CRM lead:
            </label>
            <div className="flex items-center gap-2">
              {isUpdatingRules && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
              <select
                id="possible-duplicate-action"
                value={importRules.possibleDuplicateAction}
                disabled={isUpdatingRules || isValidating}
                onChange={(e) =>
                  handleUpdateImportRules({
                    possibleDuplicateAction: e.target.value as PossibleDuplicateAction,
                  })
                }
                className="text-xs border border-border rounded-lg bg-background px-2.5 py-1.5 text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              >
                <option value="flag_and_log_activity">
                  Flag as possible duplicate & log repeat inquiry
                </option>
                <option value="skip">Skip completely (do not log)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-border/60">
            <div>
              <label
                htmlFor="non-critical-validation-action"
                className="text-xs text-foreground font-medium block"
              >
                When email or other non-critical fields (priority, campaign) have issues:
              </label>
              <p className="text-[11px] text-muted-foreground">
                You can also override individual warning rows in the table below.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                id="non-critical-validation-action"
                value={importRules.nonCriticalValidationAction ?? "allow"}
                disabled={isUpdatingRules || isValidating}
                onChange={(e) =>
                  handleUpdateImportRules({
                    nonCriticalValidationAction: e.target
                      .value as NonCriticalValidationAction,
                  })
                }
                className="text-xs border border-border rounded-lg bg-background px-2.5 py-1.5 text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              >
                <option value="allow">Allow & Import (omit invalid email to notes)</option>
                <option value="reject">Reject Rows</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Summary & Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Validation status filter">
        {filterTabs.map((tab) => {
          const isActive = statusFilter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => {
                setStatusFilter(tab.key);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors flex items-center gap-1.5 ${
                isActive
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/40"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded text-[11px] font-mono ${
                  isActive ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search name, phone, or email..."
            aria-label="Search preview rows"
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-border rounded-lg bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
          />
        </div>
        <span className="text-[11px] text-muted-foreground">
          Showing {rows.length} of {pagination.total} matching rows
        </span>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive text-xs flex items-center gap-2">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Preview Table (Desktop) & Cards (Mobile) */}
      <div className="relative">
        {isLoadingPage && (
          <div className="absolute inset-0 bg-background/60 backdrop-blur-[1px] z-10 flex items-center justify-center rounded-lg">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        )}

        {rows.length === 0 ? (
          <div className="border border-dashed border-border rounded-lg p-8 text-center text-xs text-muted-foreground">
            No rows match the current filter or search criteria.
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto border border-border rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/40 border-b border-border text-[11px] font-semibold text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 w-16">Row</th>
                    <th className="px-3 py-2.5 w-28">Status</th>
                    <th className="px-3 py-2.5 w-28">Disposition</th>
                    <th className="px-3 py-2.5">Name</th>
                    <th className="px-3 py-2.5">Phone</th>
                    <th className="px-3 py-2.5">Email</th>
                    <th className="px-3 py-2.5">Validation Details</th>
                    <th className="px-3 py-2.5 w-20 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {rows.map((row) => {
                    const primaryIssue = row.issues[0];
                    return (
                      <tr key={row.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-3 py-2.5 font-mono text-[11px] text-muted-foreground">
                          #{row.rowNumber}
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={row.validationStatus} />
                        </td>
                        <td className="px-3 py-2.5">
                          {row.validationStatus === "warning" ? (
                            <select
                              aria-label={`Action for row ${row.rowNumber}`}
                              value={row.disposition === "reject" ? "reject" : "allow"}
                              disabled={updatingRowId === row.id || isUpdatingRules}
                              onChange={(e) =>
                                handleToggleRowDisposition(
                                  row.id,
                                  e.target.value as NonCriticalValidationAction
                                )
                              }
                              className="text-[11px] font-medium border border-border rounded px-2 py-0.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                            >
                              <option value="allow">Allow (Import)</option>
                              <option value="reject">Reject</option>
                            </select>
                          ) : (
                            <DispositionBadge disposition={row.disposition} />
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-medium text-foreground max-w-[160px] truncate">
                          {row.mapped.name || <span className="text-destructive italic">Missing</span>}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-foreground max-w-[130px] truncate">
                          {row.mapped.phone || <span className="text-destructive italic">Missing</span>}
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground max-w-[170px] truncate">
                          {row.mapped.email || "—"}
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground max-w-[260px]">
                          {primaryIssue ? (
                            <div className="flex items-center gap-1.5 truncate">
                              <span className="truncate">{primaryIssue.message}</span>
                              {row.issues.length > 1 && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono">
                                  +{row.issues.length - 1}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">Ready to import</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleOpenInspect(row.id)}
                            aria-label={`Inspect row ${row.rowNumber}`}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:bg-muted text-foreground text-[11px] font-medium transition-colors"
                          >
                            <Eye className="h-3 w-3" />
                            <span>View</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden space-y-2.5">
              {rows.map((row) => (
                <div key={row.id} className="border border-border rounded-lg p-3.5 space-y-2 bg-background">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] text-muted-foreground">#{row.rowNumber}</span>
                      <StatusBadge status={row.validationStatus} />
                      {row.validationStatus === "warning" ? (
                        <select
                          aria-label={`Action for row ${row.rowNumber}`}
                          value={row.disposition === "reject" ? "reject" : "allow"}
                          disabled={updatingRowId === row.id || isUpdatingRules}
                          onChange={(e) =>
                            handleToggleRowDisposition(
                              row.id,
                              e.target.value as NonCriticalValidationAction
                            )
                          }
                          className="text-[11px] font-medium border border-border rounded px-2 py-0.5 bg-background text-foreground"
                        >
                          <option value="allow">Allow (Import)</option>
                          <option value="reject">Reject</option>
                        </select>
                      ) : (
                        <DispositionBadge disposition={row.disposition} />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenInspect(row.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-[11px] font-medium"
                    >
                      <Eye className="h-3 w-3" />
                      <span>Inspect</span>
                    </button>
                  </div>
                  <div className="text-xs space-y-0.5">
                    <p className="font-semibold text-foreground">
                      {row.mapped.name || <span className="text-destructive italic">Missing Name</span>}
                    </p>
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {row.mapped.phone || "Missing Phone"} {row.mapped.email ? `• ${row.mapped.email}` : ""}
                    </p>
                  </div>
                  {row.issues.length > 0 && (
                    <p className="text-[11px] text-muted-foreground border-t border-border/60 pt-2">
                      {row.issues[0].message}
                      {row.issues.length > 1 ? ` (+${row.issues.length - 1} more)` : ""}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Pagination Controls */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-between pt-1 text-xs">
          <span className="text-muted-foreground">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={pagination.page <= 1 || isLoadingPage}
              className="px-2.5 py-1.5 border border-border rounded-lg hover:bg-muted disabled:opacity-50 flex items-center gap-1"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              disabled={pagination.page >= pagination.totalPages || isLoadingPage}
              className="px-2.5 py-1.5 border border-border rounded-lg hover:bg-muted disabled:opacity-50 flex items-center gap-1"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-border/60">
        <button
          type="button"
          onClick={onCancelBatch}
          disabled={isCancelling}
          className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
        >
          Cancel Import
        </button>
        <div className="flex items-center justify-end gap-3">
          {summary && summary.importableCount === 0 && (
            <span className="text-xs text-destructive font-medium">
              No importable rows available. Fix mapping or upload another file.
            </span>
          )}
          <button
            type="button"
            disabled={!summary || !importRules || summary.importableCount === 0}
            onClick={() => summary && importRules && onProceedToImport({ summary, importRules })}
            className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-50"
          >
            <span>Continue to Import ({summary?.importableCount ?? 0} rows)</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Row Inspection Modal */}
      {(isInspecting || inspectedRow || inspectError) && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect staged import row"
        >
          <div className="bg-card border border-border rounded-xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2.5">
                <h4 className="text-sm font-semibold text-foreground">
                  {inspectedRow ? `Row #${inspectedRow.rowNumber} Inspection` : "Row Inspection"}
                </h4>
                {inspectedRow && <StatusBadge status={inspectedRow.validationStatus} />}
                {inspectedRow && <DispositionBadge disposition={inspectedRow.disposition} />}
              </div>
              <button
                type="button"
                onClick={() => {
                  setInspectedRow(null);
                  setInspectError(null);
                }}
                aria-label="Close inspection dialog"
                className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isInspecting && (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Loading row details...</span>
              </div>
            )}

            {inspectError && (
              <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive text-xs">
                {inspectError}
              </div>
            )}

            {inspectedRow && !isInspecting && (
              <div className="space-y-4 text-xs">
                <div className="text-[11px] text-muted-foreground">
                  Worksheet: <span className="font-medium text-foreground">{inspectedRow.sheetName}</span> •
                  Source Row: <span className="font-mono text-foreground">#{inspectedRow.rowNumber}</span>
                </div>

                {/* Validation Messages */}
                <div className="space-y-2">
                  <p className="font-semibold text-foreground">Validation Messages</p>
                  {inspectedRow.issues.length === 0 ? (
                    <p className="text-emerald-600 dark:text-emerald-400 bg-emerald-500/5 border border-emerald-500/20 rounded-lg p-2.5">
                      No issues detected. Row is ready for import.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {inspectedRow.issues.map((issue, idx) => (
                        <li
                          key={`${issue.code}-${idx}`}
                          className="p-2.5 rounded-lg border border-border bg-muted/30 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{issue.message}</span>
                            <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                              {issue.severity}
                            </span>
                          </div>
                          {issue.originalValue && (
                            <p className="text-[11px] text-muted-foreground">
                              Uploaded value: <span className="font-mono text-foreground">{issue.originalValue}</span>
                            </p>
                          )}
                          {issue.metadata?.existingLeadName && (
                            <p className="text-[11px] text-muted-foreground">
                              Matched CRM Lead:{" "}
                              <span className="font-medium text-foreground">{issue.metadata.existingLeadName}</span>
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Mapped CRM Fields */}
                {inspectedRow.mapped && (
                  <div className="space-y-2">
                    <p className="font-semibold text-foreground">Mapped CRM Fields</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-border rounded-lg p-3 bg-background">
                      {Object.entries(inspectedRow.mapped).map(([key, value]) => (
                        <div key={key} className="truncate">
                          <span className="text-[11px] text-muted-foreground">{key}: </span>
                          <span className="font-medium text-foreground">{value || "—"}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Original Raw Uploaded Values */}
                <div className="space-y-2">
                  <p className="font-semibold text-foreground">Original Uploaded Values</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-border rounded-lg p-3 bg-muted/20">
                    {Object.entries(inspectedRow.rawData).map(([header, value]) => (
                      <div key={header} className="truncate">
                        <span className="text-[11px] text-muted-foreground font-mono">{header}: </span>
                        <span className="text-foreground">{value || "—"}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
