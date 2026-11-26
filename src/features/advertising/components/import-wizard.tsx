"use client";

import * as React from "react";
import { CheckCircle2, ArrowRight, XCircle, RotateCcw, AlertTriangle, Layers, Table } from "lucide-react";
import { FileUploadDropzone, type UploadSuccessData } from "./file-upload-dropzone";
import { getActiveImportSessionAction, cancelImportBatchAction } from "../actions/import.actions";

interface StagedSessionState {
  batchId: string;
  fileName: string;
  fileSize: number;
  totalRows: number;
  sheets: Array<{
    name: string;
    rowCount: number;
    headers: string[];
  }>;
  selectedSheetName?: string;
}

interface RecoveredBatchData {
  id: string;
  fileName: string;
  fileSize: number;
  totalRows: number;
  status: string;
}

export function ImportWizard() {
  const [stagedSession, setStagedSession] = React.useState<StagedSessionState | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] = React.useState<{
    canResume: boolean;
    requiresReupload: boolean;
    batch: RecoveredBatchData;
  } | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [isCancelling, setIsCancelling] = React.useState(false);

  // Check for active staged or interrupted sessions on mount
  React.useEffect(() => {
    async function checkRecoverySession() {
      try {
        const session = await getActiveImportSessionAction();
        if (session) {
          setRecoveryPrompt(session);
        }
      } catch (err) {
        console.error("Failed to check active import session:", err);
      }
    }

    checkRecoverySession();
  }, []);

  const handleResumeSession = () => {
    if (!recoveryPrompt?.batch) return;
    const b = recoveryPrompt.batch;
    setStagedSession({
      batchId: b.id,
      fileName: b.fileName,
      fileSize: b.fileSize,
      totalRows: b.totalRows,
      sheets: [
        {
          name: "default",
          rowCount: b.totalRows,
          headers: [],
        },
      ],
    });
    setRecoveryPrompt(null);
  };

  const handleDiscardRecoverySession = async () => {
    if (!recoveryPrompt?.batch?.id) return;
    setIsCancelling(true);
    try {
      await cancelImportBatchAction(recoveryPrompt.batch.id);
      setRecoveryPrompt(null);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to discard session.");
    } finally {
      setIsCancelling(false);
    }
  };

  const handleUploadSuccess = (data: UploadSuccessData) => {
    setStagedSession({
      batchId: data.batchId,
      fileName: data.fileName,
      fileSize: data.fileSize,
      totalRows: data.totalRows,
      sheets: data.sheets,
      selectedSheetName: data.sheets[0]?.name || "default",
    });
  };

  const handleCancelActiveSession = async () => {
    if (!stagedSession) return;
    setIsCancelling(true);
    setActionError(null);
    try {
      await cancelImportBatchAction(stagedSession.batchId);
      setStagedSession(null);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to cancel import batch.");
    } finally {
      setIsCancelling(false);
    }
  };

  const steps = [
    { number: 1, label: "Upload File" },
    { number: 2, label: "Sheet & Headers" },
    { number: 3, label: "Column Mapping" },
    { number: 4, label: "Validation & Preview" },
    { number: 5, label: "Import Confirmation" },
  ];

  return (
    <div className="space-y-6">
      {/* Wizard Step Progress Tracker */}
      <div className="border border-border/80 rounded-xl bg-card p-4">
        <nav className="flex items-center justify-between max-w-4xl mx-auto overflow-x-auto no-scrollbar py-1">
          {steps.map((step, idx) => {
            const isCompleted = stagedSession ? step.number < 2 : false;
            const isCurrent = stagedSession ? step.number === 2 : step.number === 1;

            return (
              <div key={step.number} className="flex items-center gap-2 sm:gap-3 shrink-0">
                <div
                  className={`h-7 w-7 rounded-full flex items-center justify-center text-xs font-semibold transition-colors ${
                    isCompleted
                      ? "bg-primary text-primary-foreground"
                      : isCurrent
                      ? "border-2 border-primary text-primary bg-primary/10"
                      : "border border-border text-muted-foreground bg-muted/40"
                  }`}
                >
                  {isCompleted ? <CheckCircle2 className="h-4 w-4" /> : step.number}
                </div>
                <span
                  className={`text-xs font-medium ${
                    isCurrent ? "text-foreground font-semibold" : "text-muted-foreground"
                  }`}
                >
                  {step.label}
                </span>
                {idx < steps.length - 1 && (
                  <div className="w-8 sm:w-16 h-px bg-border/80 mx-1 sm:mx-2 hidden sm:block" />
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Recovery Prompt for Resumable Staged Session */}
      {recoveryPrompt?.canResume && (
        <div className="p-4 rounded-xl border border-primary/30 bg-primary/5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <RotateCcw className="h-4 w-4" />
            </div>
            <div>
              <p className="font-semibold text-foreground">Active Staged Import Session Found</p>
              <p className="text-muted-foreground mt-0.5">
                File <span className="font-medium text-foreground">{recoveryPrompt.batch.fileName}</span> (
                {recoveryPrompt.batch.totalRows} rows staged) is ready for mapping.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={handleDiscardRecoverySession}
              disabled={isCancelling}
              className="px-3 py-1.5 border border-border rounded-lg text-muted-foreground hover:bg-muted font-medium transition-colors"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={handleResumeSession}
              className="px-3.5 py-1.5 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors shadow-sm"
            >
              Resume Session
            </button>
          </div>
        </div>
      )}

      {/* Recovery Alert for Interrupted / Failed Session */}
      {recoveryPrompt?.requiresReupload && (
        <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">Previous Upload Interrupted</p>
            <p className="opacity-90">
              A previous upload for <span className="font-medium">{recoveryPrompt.batch.fileName}</span> was
              interrupted during staging. Please upload the spreadsheet again to ensure all rows are securely staged.
            </p>
          </div>
        </div>
      )}

      {/* Action Error Callout */}
      {actionError && (
        <div className="p-3.5 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive flex items-center gap-2 text-xs">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Step 1: File Upload Component */}
      {!stagedSession ? (
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Upload Lead Spreadsheet</h3>
            <p className="text-xs text-muted-foreground">
              Select or drop your .csv or .xlsx file. The system will inspect file headers, ensure archive security,
              and stage raw records for column mapping.
            </p>
          </div>
          <FileUploadDropzone onUploadSuccess={handleUploadSuccess} />
        </div>
      ) : (
        /* Staged Batch Summary & Phase 1.1 Complete Card */
        <div className="border border-border rounded-xl bg-card p-6 space-y-6">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Spreadsheet Staged Successfully</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Batch <span className="font-mono text-foreground font-medium">{stagedSession.batchId.slice(0, 8)}</span>{" "}
                  • {stagedSession.totalRows} data rows staged in database
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCancelActiveSession}
              disabled={isCancelling}
              className="text-xs font-medium text-destructive hover:text-destructive/80 transition-colors"
            >
              Discard Batch
            </button>
          </div>

          {/* Staged Details Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Source File</p>
              <p className="font-semibold text-foreground truncate">{stagedSession.fileName}</p>
            </div>
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Total Data Rows</p>
              <p className="font-semibold text-foreground">{stagedSession.totalRows} rows</p>
            </div>
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Worksheets</p>
              <p className="font-semibold text-foreground">{stagedSession.sheets.length} sheet(s)</p>
            </div>
          </div>

          {/* Worksheets & Detected Headers */}
          <div className="space-y-3 pt-2 border-t border-border/60">
            <h4 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-primary" />
              <span>Detected Worksheets & Column Headers</span>
            </h4>

            <div className="space-y-2">
              {stagedSession.sheets.map((sheet) => (
                <div key={sheet.name} className="p-3.5 rounded-lg border border-border/70 bg-card space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <Table className="h-3.5 w-3.5 text-muted-foreground" />
                      {sheet.name}
                    </span>
                    <span className="text-muted-foreground font-medium">{sheet.rowCount} rows</span>
                  </div>

                  {sheet.headers.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {sheet.headers.map((header) => (
                        <span
                          key={header}
                          className="px-2 py-0.5 bg-muted text-muted-foreground rounded text-[11px] font-mono border border-border/50"
                        >
                          {header}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Navigation to Phase 1.2 / 1.3 */}
          <div className="flex items-center justify-between pt-4 border-t border-border/60">
            <button
              type="button"
              onClick={handleCancelActiveSession}
              disabled={isCancelling}
              className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
            >
              Cancel Import
            </button>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground hidden sm:inline">
                Phase 1.1 Foundation Complete
              </span>
              <button
                type="button"
                className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center gap-1.5"
                title="Phase 1.2 Column Mapping will connect to this staged batch"
              >
                <span>Continue to Column Mapping</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
