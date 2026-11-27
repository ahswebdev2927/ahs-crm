"use client";

import * as React from "react";
import { UploadCloud, FileSpreadsheet, X, AlertCircle, Loader2 } from "lucide-react";
import { FILE_UPLOAD_CONFIG } from "../constants";
import type { InspectResult } from "../services/file-parser.service";
import {
  inspectSpreadsheetFile,
  uploadAndStageSpreadsheetFile,
  type UploadSuccessData,
} from "../utils/upload-spreadsheet";

export type { UploadSuccessData };

interface FileUploadDropzoneProps {
  onUploadSuccess: (data: UploadSuccessData) => void;
  onRequiresSheetSelection?: (payload: { file: File; inspectResult: InspectResult }) => void;
  disabled?: boolean;
}

export function FileUploadDropzone({
  onUploadSuccess,
  onRequiresSheetSelection,
  disabled = false,
}: FileUploadDropzoneProps) {
  const [isDragging, setIsDragging] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const [isUploading, setIsUploading] = React.useState(false);
  const [uploadPercent, setUploadPercent] = React.useState(0);
  const [serverStage, setServerStage] = React.useState<string | null>(null);
  const [chunkProgress, setChunkProgress] = React.useState<{
    current: number;
    total: number;
    stagedRows: number;
  } | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
  };

  const validateClientFile = (selectedFile: File): string | null => {
    if (selectedFile.size <= 0) {
      return "The selected file is empty (0 bytes).";
    }

    if (selectedFile.size > FILE_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES) {
      return `File size exceeds the 5 MB limit (file size: ${formatFileSize(selectedFile.size)}).`;
    }

    const lowerName = selectedFile.name.toLowerCase();
    const hasValidExt = FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    if (!hasValidExt) {
      return `Invalid format. Only ${FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.join(", ")} files are supported.`;
    }

    return null;
  };

  const handleFileSelect = (selectedFile: File) => {
    setError(null);
    const validationError = validateClientFile(selectedFile);
    if (validationError) {
      setError(validationError);
      setFile(null);
      return;
    }
    setFile(selectedFile);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled && !isUploading) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    if (disabled || isUploading) return;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  const handleUpload = async () => {
    if (!file || isUploading) return;

    setError(null);
    setIsUploading(true);
    setUploadPercent(0);
    setServerStage("Inspecting spreadsheet structure...");
    setChunkProgress(null);

    abortControllerRef.current = new AbortController();

    try {
      // Step 1: Inspect workbook/CSV metadata without staging any rows
      const inspectResult = await inspectSpreadsheetFile(file, abortControllerRef.current.signal);

      // Step 2: If multi-sheet XLSX, hand off to Step 2 worksheet selector
      if (inspectResult.sheets.length > 1 && onRequiresSheetSelection) {
        setIsUploading(false);
        setServerStage(null);
        onRequiresSheetSelection({ file, inspectResult });
        return;
      }

      // Step 3: For CSV or single-sheet XLSX, auto-select and stage immediately
      const singleSheet = inspectResult.sheets[0];
      const stagedData = await uploadAndStageSpreadsheetFile(
        file,
        {
          selectedSheet: singleSheet?.name,
          headerRowNumber: singleSheet?.detectedHeaderRow,
        },
        {
          signal: abortControllerRef.current.signal,
          onStageChange: setServerStage,
          onUploadPercent: setUploadPercent,
          onChunkProgress: setChunkProgress,
        }
      );

      setTimeout(() => {
        setIsUploading(false);
        onUploadSuccess(stagedData);
      }, 300);
    } catch (err: unknown) {
      setIsUploading(false);
      setError(err instanceof Error ? err.message : "An unexpected upload error occurred.");
    }
  };

  const handleResetFile = () => {
    if (isUploading) return;
    setFile(null);
    setError(null);
    setUploadPercent(0);
    setServerStage(null);
    setChunkProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className="space-y-4 w-full">
      {!file ? (
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !disabled && fileInputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-8 sm:p-12 text-center cursor-pointer transition-all ${
            isDragging
              ? "border-primary bg-primary/5 scale-[1.005]"
              : "border-border hover:border-primary/50 hover:bg-muted/30"
          } ${disabled ? "opacity-60 cursor-not-allowed pointer-events-none" : ""}`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xlsx"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files[0]) {
                handleFileSelect(e.target.files[0]);
              }
            }}
            disabled={disabled}
          />
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="h-14 w-14 rounded-full bg-primary/10 flex items-center justify-center text-primary">
              <UploadCloud className="h-7 w-7" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                Click to upload or drag and drop spreadsheet
              </p>
              <p className="text-xs text-muted-foreground">
                Supported formats: <span className="font-medium text-foreground">.csv</span> or{" "}
                <span className="font-medium text-foreground">.xlsx</span> (Max 5 MB & 1,100 data rows)
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="border border-border rounded-xl p-5 bg-card space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-y-0 gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 text-primary">
                <FileSpreadsheet className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground truncate max-w-sm sm:max-w-md">
                  {file.name}
                </p>
                <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                  <span>{formatFileSize(file.size)}</span>
                  <span>•</span>
                  <span className="uppercase font-medium px-1.5 py-0.5 bg-muted rounded text-[10px]">
                    {file.name.toLowerCase().endsWith(".csv") ? "CSV Document" : "Excel Workbook"}
                  </span>
                </div>
              </div>
            </div>

            {!isUploading && (
              <button
                type="button"
                onClick={handleResetFile}
                className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Remove file"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {isUploading && (
            <div className="space-y-3 pt-2 border-t border-border/60">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  {serverStage || "Processing..."}
                </span>
                <span className="text-muted-foreground font-mono">{uploadPercent}%</span>
              </div>

              <div className="w-full bg-muted rounded-full h-2 overflow-hidden">
                <div
                  className="bg-primary h-full transition-all duration-300 rounded-full"
                  style={{ width: `${uploadPercent}%` }}
                />
              </div>

              {chunkProgress && (
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    Chunk {chunkProgress.current} of {chunkProgress.total}
                  </span>
                  <span>{chunkProgress.stagedRows} rows staged</span>
                </div>
              )}
            </div>
          )}

          {!isUploading && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={handleResetFile}
                className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
              >
                Choose different file
              </button>
              <button
                type="button"
                onClick={handleUpload}
                className="px-4 py-1.5 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center gap-1.5"
              >
                <UploadCloud className="h-4 w-4" />
                <span>Inspect & Upload</span>
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive flex items-start gap-2.5 text-xs">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold">Upload failed</p>
            <p className="text-destructive/90">{error}</p>
          </div>
        </div>
      )}
    </div>
  );
}
