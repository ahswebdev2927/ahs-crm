"use client";

import * as React from "react";
import {
  CheckCircle2,
  ArrowRight,
  XCircle,
  RotateCcw,
  AlertTriangle,
  Layers,
  Table,
  Loader2,
  FileSpreadsheet,
} from "lucide-react";
import { FileUploadDropzone, type UploadSuccessData } from "./file-upload-dropzone";
import { getActiveImportSessionAction, cancelImportBatchAction } from "../actions/import.actions";
import type { InspectResult } from "../services/file-parser.service";
import { uploadAndStageSpreadsheetFile } from "../utils/upload-spreadsheet";

interface StagedSessionState {
  batchId: string;
  fileName: string;
  fileSize: number;
  selectedSheet: string;
  headerRowNumber: number;
  totalRows: number;
  sheets: Array<{
    name: string;
    rowCount: number;
    headers: string[];
  }>;
}

interface PendingInspectionState {
  file: File;
  inspectResult: InspectResult;
  selectedSheet: string;
  headerRowNumber: number;
}

interface RecoveredBatchData {
  id: string;
  fileName: string;
  fileSize: number;
  selectedSheet?: string | null;
  headerRowNumber?: number | null;
  totalRows: number;
  status: string;
}

export function ImportWizard() {
  const [stagedSession, setStagedSession] = React.useState<StagedSessionState | null>(null);
  const [pendingInspection, setPendingInspection] = React.useState<PendingInspectionState | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] = React.useState<{
    canResume: boolean;
    requiresReupload: boolean;
    batch: RecoveredBatchData;
  } | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [isCancelling, setIsCancelling] = React.useState(false);

  // Staging progress state for Step 2 confirmation
  const [isStagingSheet, setIsStagingSheet] = React.useState(false);
  const [stagingStage, setStagingStage] = React.useState<string | null>(null);
  const [stagingPercent, setStagingPercent] = React.useState(0);
  const [stagingChunk, setStagingChunk] = React.useState<{
    current: number;
    total: number;
    stagedRows: number;
  } | null>(null);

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
    const sheetName = b.selectedSheet || "default";
    setStagedSession({
      batchId: b.id,
      fileName: b.fileName,
      fileSize: b.fileSize,
      selectedSheet: sheetName,
      headerRowNumber: b.headerRowNumber || 1,
      totalRows: b.totalRows,
      sheets: [
        {
          name: sheetName,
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

  const handleRequiresSheetSelection = ({
    file,
    inspectResult,
  }: {
    file: File;
    inspectResult: InspectResult;
  }) => {
    setActionError(null);
    const firstSheet = inspectResult.sheets[0];
    setPendingInspection({
      file,
      inspectResult,
      selectedSheet: firstSheet?.name || "",
      headerRowNumber: firstSheet?.detectedHeaderRow || 1,
    });
  };

  const handleSelectWorksheet = (sheetName: string) => {
    if (!pendingInspection || isStagingSheet) return;
    const sheet = pendingInspection.inspectResult.sheets.find((s) => s.name === sheetName);
    setPendingInspection({
      ...pendingInspection,
      selectedSheet: sheetName,
      headerRowNumber: sheet?.detectedHeaderRow || 1,
    });
    setActionError(null);
  };

  const handleConfirmSheetStaging = async () => {
    if (!pendingInspection || isStagingSheet) return;
    setActionError(null);
    setIsStagingSheet(true);
    setStagingPercent(0);
    setStagingChunk(null);

    try {
      const stagedData = await uploadAndStageSpreadsheetFile(
        pendingInspection.file,
        {
          selectedSheet: pendingInspection.selectedSheet,
          headerRowNumber: pendingInspection.headerRowNumber,
        },
        {
          onStageChange: setStagingStage,
          onUploadPercent: setStagingPercent,
          onChunkProgress: setStagingChunk,
        }
      );

      setPendingInspection(null);
      setIsStagingSheet(false);
      handleUploadSuccess(stagedData);
    } catch (err: unknown) {
      setIsStagingSheet(false);
      setActionError(err instanceof Error ? err.message : "Failed to stage selected worksheet.");
    }
  };

  const handleCancelSheetSelection = () => {
    if (isStagingSheet) return;
    setPendingInspection(null);
    setActionError(null);
  };

  const handleUploadSuccess = (data: UploadSuccessData) => {
    setPendingInspection(null);
    setStagedSession({
      batchId: data.batchId,
      fileName: data.fileName,
      fileSize: data.fileSize,
      selectedSheet: data.selectedSheet || data.sheets[0]?.name || "default",
      headerRowNumber: data.headerRowNumber || 1,
      totalRows: data.totalRows,
      sheets: data.sheets,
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

  const currentStep = stagedSession ? 3 : pendingInspection ? 2 : 1;
  const activeInspectSheet = pendingInspection?.inspectResult.sheets.find(
    (s) => s.name === pendingInspection.selectedSheet
  );

  return (
    <div className="space-y-6">
      {/* Wizard Step Progress Tracker */}
      <div className="border border-border/80 rounded-xl bg-card p-4">
        <nav className="flex items-center justify-between max-w-4xl mx-auto overflow-x-auto no-scrollbar py-1">
          {steps.map((step, idx) => {
            const isCompleted = step.number < currentStep;
            const isCurrent = step.number === currentStep;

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
      {!pendingInspection && !stagedSession && (
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Upload Lead Spreadsheet</h3>
            <p className="text-xs text-muted-foreground">
              Select or drop your .csv or .xlsx file. Multi-sheet workbooks will let you pick which worksheet and header
              row to import before staging.
            </p>
          </div>
          <FileUploadDropzone
            onUploadSuccess={handleUploadSuccess}
            onRequiresSheetSelection={handleRequiresSheetSelection}
          />
        </div>
      )}

      {/* Step 2: Worksheet & Header Row Selection (Multi-sheet XLSX) */}
      {pendingInspection && !stagedSession && (
        <div className="border border-border rounded-xl bg-card p-6 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Select Worksheet & Header Row</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  <span className="font-medium text-foreground">{pendingInspection.file.name}</span> contains{" "}
                  {pendingInspection.inspectResult.sheets.length} worksheets. Only the selected worksheet will be
                  staged.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCancelSheetSelection}
              disabled={isStagingSheet}
              className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              Choose different file
            </button>
          </div>

          {/* Worksheet Radio Cards */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-primary" />
              <span>1. Choose Worksheet</span>
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5" role="radiogroup" aria-label="Worksheet selection">
              {pendingInspection.inspectResult.sheets.map((sheet) => {
                const isSelected = sheet.name === pendingInspection.selectedSheet;
                return (
                  <button
                    key={sheet.name}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isStagingSheet}
                    onClick={() => handleSelectWorksheet(sheet.name)}
                    className={`text-left p-3.5 rounded-lg border transition-all ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border hover:border-primary/40 hover:bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-foreground truncate">{sheet.name}</span>
                      <span className="text-muted-foreground shrink-0 ml-2">~{sheet.estimatedRowCount} rows</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1 truncate">
                      {sheet.headers.length > 0 ? sheet.headers.join(", ") : "No headers detected"}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Header Row Preview Table */}
          {activeInspectSheet && activeInspectSheet.previewRows.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-border/60">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Table className="h-3.5 w-3.5 text-primary" />
                  <span>2. Confirm Header Row (Click a row if your headers are not on row {pendingInspection.headerRowNumber})</span>
                </p>
                <span className="text-[11px] text-muted-foreground">
                  Selected header: Row {pendingInspection.headerRowNumber}
                </span>
              </div>

              <div className="overflow-x-auto border border-border rounded-lg">
                <table className="w-full text-xs text-left">
                  <tbody className="divide-y divide-border/60">
                    {activeInspectSheet.previewRows.map((row) => {
                      const isHeader = row.rowNumber === pendingInspection.headerRowNumber;
                      return (
                        <tr
                          key={row.rowNumber}
                          onClick={() =>
                            !isStagingSheet &&
                            setPendingInspection({
                              ...pendingInspection,
                              headerRowNumber: row.rowNumber,
                            })
                          }
                          className={`cursor-pointer transition-colors ${
                            isHeader
                              ? "bg-primary/10 font-semibold text-foreground"
                              : "hover:bg-muted/40 text-muted-foreground"
                          }`}
                        >
                          <td className="px-3 py-2 font-mono text-[11px] w-16 shrink-0 border-r border-border/60">
                            Row {row.rowNumber}
                          </td>
                          {row.cells.map((cell, idx) => (
                            <td key={idx} className="px-3 py-2 max-w-[180px] truncate">
                              {cell || <span className="opacity-40">—</span>}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Staging Progress */}
          {isStagingSheet && (
            <div className="space-y-2.5 pt-2 border-t border-border/60">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  {stagingStage || "Staging selected worksheet..."}
                </span>
                <span className="text-muted-foreground font-mono">{stagingPercent}%</span>
              </div>
              <div className="w-full bg-muted rounded-full h-2 overflow-hidden">
                <div
                  className="bg-primary h-full transition-all duration-300 rounded-full"
                  style={{ width: `${stagingPercent}%` }}
                />
              </div>
              {stagingChunk && (
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    Chunk {stagingChunk.current} of {stagingChunk.total}
                  </span>
                  <span>{stagingChunk.stagedRows} rows staged</span>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-4 border-t border-border/60">
            <button
              type="button"
              onClick={handleCancelSheetSelection}
              disabled={isStagingSheet}
              className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmSheetStaging}
              disabled={isStagingSheet || !pendingInspection.selectedSheet}
              className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-60"
            >
              <span>Confirm & Stage Worksheet</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Staged Batch Summary (Ready for Phase 1.3 Column Mapping) */}
      {stagedSession && (
        <div className="border border-border rounded-xl bg-card p-6 space-y-6">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Worksheet Staged Successfully</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Batch <span className="font-mono text-foreground font-medium">{stagedSession.batchId.slice(0, 8)}</span>{" "}
                  • {stagedSession.totalRows} data rows staged from{" "}
                  <span className="font-medium text-foreground">{stagedSession.selectedSheet}</span> (header row{" "}
                  {stagedSession.headerRowNumber})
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Source File</p>
              <p className="font-semibold text-foreground truncate">{stagedSession.fileName}</p>
            </div>
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Selected Worksheet</p>
              <p className="font-semibold text-foreground truncate">{stagedSession.selectedSheet}</p>
            </div>
            <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 space-y-1">
              <p className="text-muted-foreground font-medium">Staged Data Rows</p>
              <p className="font-semibold text-foreground">{stagedSession.totalRows} rows</p>
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-border/60">
            <h4 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Table className="h-3.5 w-3.5 text-primary" />
              <span>Detected Column Headers</span>
            </h4>

            <div className="space-y-2">
              {stagedSession.sheets.map((sheet) => (
                <div key={sheet.name} className="p-3.5 rounded-lg border border-border/70 bg-card space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-foreground">{sheet.name}</span>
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
                Phase 1.2 Parsing Complete
              </span>
              <button
                type="button"
                className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center gap-1.5"
                title="Phase 1.3 Column Mapping will connect to this staged batch"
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
