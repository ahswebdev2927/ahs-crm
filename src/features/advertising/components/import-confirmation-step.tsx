"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { IMPORT_PROCESSING_CONFIG } from "../constants";
import type { ImportRulesConfig, ValidationSummary } from "../schemas/import-preview.schema";

interface ImportProgressState {
  status: string;
  stage: string;
  mode?: "initial" | "retry";
  currentChunk: number;
  totalChunks: number;
  processedRows: number;
  totalProcessableRows: number;
  importedCount: number;
  duplicateCount: number;
  failedCount: number;
  retryableFailedCount: number;
  errorMessage?: string;
}

interface ImportConfirmationStepProps {
  batchId: string;
  fileName: string;
  previewSummary: ValidationSummary;
  importRules: ImportRulesConfig | null;
  initialBatchStatus?: string;
  isCancelling: boolean;
  onBackToPreview: () => void;
  onCancelBatch: () => void;
  onStartNewImport: () => void;
}

export function ImportConfirmationStep({
  batchId,
  fileName,
  previewSummary,
  importRules,
  initialBatchStatus = "staged",
  isCancelling,
  onBackToPreview,
  onCancelBatch,
  onStartNewImport,
}: ImportConfirmationStepProps) {
  const [phase, setPhase] = React.useState<"ready" | "processing" | "completed" | "failed">(
    initialBatchStatus === "processing"
      ? "processing"
      : initialBatchStatus === "completed"
      ? "completed"
      : initialBatchStatus === "failed"
      ? "failed"
      : "ready"
  );
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [progress, setProgress] = React.useState<ImportProgressState>({
    status: initialBatchStatus,
    stage: initialBatchStatus === "processing" ? "processing_rows" : "ready",
    currentChunk: 0,
    totalChunks: 0,
    processedRows: 0,
    totalProcessableRows:
      (previewSummary.dispositionSummary?.willImport ?? previewSummary.importableCount) +
      (previewSummary.dispositionSummary?.willFlag ?? 0),
    importedCount: 0,
    duplicateCount: 0,
    failedCount: 0,
    retryableFailedCount: 0,
  });

  const pollProgress = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/progress`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.data) {
        return;
      }

      const d = json.data as ImportProgressState;
      setProgress(d);

      if (d.status === "completed") {
        setPhase("completed");
      } else if (d.status === "failed") {
        setPhase("failed");
        setError(d.errorMessage || "Import processing failed unexpectedly.");
      }
    } catch {
      // Transient polling error; next tick will retry
    }
  }, [batchId]);

  React.useEffect(() => {
    if (phase !== "processing") return;

    let cancelled = false;
    const runPoll = async () => {
      if (cancelled) return;
      await pollProgress();
    };

    const initialTimer = setTimeout(() => {
      void runPoll();
    }, 0);
    const interval = setInterval(() => {
      void runPoll();
    }, IMPORT_PROCESSING_CONFIG.POLLING_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [phase, pollProgress]);

  const handleConfirmImport = async () => {
    if (isSubmitting || phase !== "ready") return;
    setIsSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.success) {
        throw new Error(json?.message || "Failed to start import processing.");
      }

      setPhase("processing");
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Unable to start import processing."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRetryFailedRows = async () => {
    if (isSubmitting || phase === "processing") return;
    setIsSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.success) {
        throw new Error(json?.message || "Failed to retry failed rows.");
      }

      setPhase("processing");
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Unable to queue failed rows for retry."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const willImport =
    previewSummary.dispositionSummary?.willImport ?? previewSummary.importableCount;
  const willFlag = previewSummary.dispositionSummary?.willFlag ?? 0;
  const willSkip = previewSummary.dispositionSummary?.willSkip ?? 0;
  const willReject =
    previewSummary.dispositionSummary?.willReject ?? previewSummary.invalidCount;

  const totalTarget = Math.max(1, progress.totalProcessableRows || willImport + willFlag);
  const progressPercent =
    phase === "completed"
      ? 100
      : Math.min(99, Math.round((progress.processedRows / totalTarget) * 100));

  return (
    <div className="border border-border rounded-xl bg-card p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className={`h-10 w-10 rounded-full flex items-center justify-center shrink-0 ${
              phase === "completed" && progress.failedCount === 0
                ? "bg-emerald-500/10 text-emerald-600"
                : phase === "completed" && progress.failedCount > 0
                ? "bg-amber-500/10 text-amber-600"
                : phase === "failed"
                ? "bg-destructive/10 text-destructive"
                : "bg-primary/10 text-primary"
            }`}
          >
            {phase === "processing" ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : phase === "completed" && progress.failedCount === 0 ? (
              <CheckCircle2 className="h-5 w-5" />
            ) : phase === "completed" || phase === "failed" ? (
              <AlertTriangle className="h-5 w-5" />
            ) : (
              <Play className="h-5 w-5" />
            )}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              {phase === "ready"
                ? "Confirm & start import"
                : phase === "processing"
                ? "Importing leads into CRM..."
                : phase === "completed" && progress.failedCount === 0
                ? "Import completed successfully"
                : phase === "completed"
                ? "Import completed with partial failures"
                : "Import failed"}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              File <span className="font-medium text-foreground">{fileName}</span> • Batch{" "}
              <span className="font-mono text-foreground font-medium">
                {batchId.slice(0, 8)}
              </span>
            </p>
            {importRules && phase === "ready" && (
              <p className="text-[11px] text-muted-foreground mt-1">
                Possible CRM duplicate rule:{" "}
                <span className="font-medium text-foreground">
                  {importRules.possibleDuplicateAction === "flag_and_log_activity"
                    ? "Flag as possible duplicate & log repeat inquiry"
                    : "Skip completely"}
                </span>
              </p>
            )}
          </div>
        </div>

        {phase === "ready" && (
          <button
            type="button"
            onClick={onBackToPreview}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline self-start"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to preview
          </button>
        )}
      </div>

      {/* Error Alert */}
      {error && (
        <div className="p-3.5 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive flex items-center gap-2 text-xs">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Pre-confirm Disposition Summary */}
      {phase === "ready" && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-3 rounded-lg border border-emerald-500/20 bg-emerald-500/5">
            <p className="text-[11px] font-medium text-muted-foreground">Will import</p>
            <p className="text-lg font-semibold text-emerald-600 mt-0.5">{willImport}</p>
          </div>
          <div className="p-3 rounded-lg border border-amber-500/20 bg-amber-500/5">
            <p className="text-[11px] font-medium text-muted-foreground">
              Flagged duplicates
            </p>
            <p className="text-lg font-semibold text-amber-600 mt-0.5">{willFlag}</p>
          </div>
          <div className="p-3 rounded-lg border border-border bg-muted/30">
            <p className="text-[11px] font-medium text-muted-foreground">Will skip</p>
            <p className="text-lg font-semibold text-foreground mt-0.5">{willSkip}</p>
          </div>
          <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/5">
            <p className="text-[11px] font-medium text-muted-foreground">Rejected</p>
            <p className="text-lg font-semibold text-destructive mt-0.5">{willReject}</p>
          </div>
        </div>
      )}

      {/* Live Processing Progress */}
      {phase === "processing" && (
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">
                {progress.mode === "retry"
                  ? "Retrying failed rows..."
                  : "Creating CRM leads & applying assignment rules..."}
              </span>
              <span className="font-mono text-muted-foreground">{progressPercent}%</span>
            </div>
            <div
              className="w-full bg-muted rounded-full h-2.5 overflow-hidden"
              role="progressbar"
              aria-valuenow={progressPercent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="bg-primary h-full transition-all duration-300 rounded-full"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>
                {progress.processedRows} of {progress.totalProcessableRows} actionable rows
                processed
              </span>
              {progress.totalChunks > 0 && (
                <span>
                  Chunk {progress.currentChunk} of {progress.totalChunks}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="p-3 rounded-lg border border-border bg-muted/20">
              <p className="text-[11px] text-muted-foreground">Imported</p>
              <p className="text-base font-semibold text-emerald-600">
                {progress.importedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-border bg-muted/20">
              <p className="text-[11px] text-muted-foreground">Duplicates / Flagged</p>
              <p className="text-base font-semibold text-amber-600">
                {progress.duplicateCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-border bg-muted/20">
              <p className="text-[11px] text-muted-foreground">Failed / Rejected</p>
              <p className="text-base font-semibold text-destructive">
                {progress.failedCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Completed / Failed Results */}
      {(phase === "completed" || phase === "failed") && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg border border-emerald-500/20 bg-emerald-500/5">
              <p className="text-[11px] font-medium text-muted-foreground">
                Leads imported
              </p>
              <p className="text-lg font-semibold text-emerald-600 mt-0.5">
                {progress.importedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-amber-500/20 bg-amber-500/5">
              <p className="text-[11px] font-medium text-muted-foreground">
                Duplicates / Flagged
              </p>
              <p className="text-lg font-semibold text-amber-600 mt-0.5">
                {progress.duplicateCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/5">
              <p className="text-[11px] font-medium text-muted-foreground">
                Failed / Rejected
              </p>
              <p className="text-lg font-semibold text-destructive mt-0.5">
                {progress.failedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-border bg-muted/30">
              <p className="text-[11px] font-medium text-muted-foreground">
                Retryable failures
              </p>
              <p className="text-lg font-semibold text-foreground mt-0.5">
                {progress.retryableFailedCount}
              </p>
            </div>
          </div>

          {phase === "completed" && progress.retryableFailedCount > 0 && (
            <div className="p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
              <span>
                {progress.retryableFailedCount} valid row(s) encountered transient errors
                during CRM creation. Successfully imported leads were preserved.
              </span>
            </div>
          )}
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-border/60">
        {phase === "ready" ? (
          <>
            <button
              type="button"
              onClick={onCancelBatch}
              disabled={isCancelling || isSubmitting}
              className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors disabled:opacity-50"
            >
              Cancel import
            </button>
            <button
              type="button"
              onClick={handleConfirmImport}
              disabled={isSubmitting || isCancelling}
              className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Starting import...</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>Confirm & start import</span>
                </>
              )}
            </button>
          </>
        ) : phase === "processing" ? (
          <p className="text-[11px] text-muted-foreground">
            You can safely refresh this page; import progress is tracked on the server.
          </p>
        ) : (
          <>
            <button
              type="button"
              onClick={onStartNewImport}
              className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-foreground transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Start new import</span>
            </button>

            <div className="flex flex-wrap items-center gap-2 justify-end">
              {progress.retryableFailedCount > 0 && (
                <button
                  type="button"
                  onClick={handleRetryFailedRows}
                  disabled={isSubmitting}
                  className="px-3.5 py-2 text-xs font-medium border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 rounded-lg hover:bg-amber-500/20 transition-colors inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {isSubmitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Retry failed rows ({progress.retryableFailedCount})</span>
                </button>
              )}

              <Link
                href="/sales/leads"
                className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm inline-flex items-center gap-1.5"
              >
                <span>View CRM leads</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
