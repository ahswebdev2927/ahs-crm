"use client";

import * as React from "react";
import { UploadCloud, FileSpreadsheet, X, AlertCircle, Loader2 } from "lucide-react";
import { FILE_UPLOAD_CONFIG } from "../constants";

export interface UploadSuccessData {
  batchId: string;
  fileName: string;
  fileSize: number;
  totalRows: number;
  sheets: Array<{
    name: string;
    rowCount: number;
    headers: string[];
  }>;
  status: string;
}

interface FileUploadDropzoneProps {
  onUploadSuccess: (data: UploadSuccessData) => void;
  disabled?: boolean;
}

export function FileUploadDropzone({ onUploadSuccess, disabled = false }: FileUploadDropzoneProps) {
  const [isDragging, setIsDragging] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Upload & Progress State
  const [isUploading, setIsUploading] = React.useState(false);
  const [uploadPercent, setUploadPercent] = React.useState(0);
  const [serverStage, setServerStage] = React.useState<string | null>(null);
  const [chunkProgress, setChunkProgress] = React.useState<{ current: number; total: number; stagedRows: number } | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const isPollingRef = React.useRef(false);
  const pollIntervalRef = React.useRef<NodeJS.Timeout | null>(null);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  // Cleanup polling on unmount
  React.useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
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

  const startProgressPolling = (batchId: string) => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
    }

    pollIntervalRef.current = setInterval(async () => {
      // Guard against overlapping requests
      if (isPollingRef.current) return;
      isPollingRef.current = true;

      try {
        const res = await fetch(`/api/advertising/import/batches/${batchId}/progress`, {
          cache: "no-store",
        });
        if (!res.ok) return;

        const json = await res.json();
        if (json.success && json.data) {
          const { status, stage, currentChunk, totalChunks, stagedRows, errorMessage } = json.data;

          if (stage) setServerStage(stage);
          if (totalChunks > 0) {
            setChunkProgress({ current: currentChunk, total: totalChunks, stagedRows });
          }

          // Terminal states: stop polling immediately
          if (status === "staged" || status === "failed" || status === "cancelled") {
            if (pollIntervalRef.current) {
              clearInterval(pollIntervalRef.current);
              pollIntervalRef.current = null;
            }
            if (status === "failed") {
              setError(errorMessage || "Server-side staging failed.");
              setIsUploading(false);
            }
          }
        }
      } catch (err) {
        console.error("Progress polling error:", err);
      } finally {
        isPollingRef.current = false;
      }
    }, FILE_UPLOAD_CONFIG.POLLING_INTERVAL_MS);
  };

  const handleUpload = async () => {
    if (!file || isUploading) return;

    setError(null);
    setIsUploading(true);
    setUploadPercent(0);
    setServerStage("Initializing upload session...");
    setChunkProgress(null);

    abortControllerRef.current = new AbortController();

    try {
      // Step 1: Initialize batch session with preliminary file metadata
      const initRes = await fetch("/api/advertising/import/batches/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          fileSize: file.size,
        }),
        signal: abortControllerRef.current.signal,
      });

      if (!initRes.ok) {
        const errorJson = await initRes.json();
        throw new Error(errorJson.message || "Failed to initialize import session.");
      }

      const initData = await initRes.json();
      const batchId = initData.data.batchId;

      // Start live server staging progress polling (1 second interval)
      startProgressPolling(batchId);

      // Step 2: Upload file payload with real browser-to-server progress tracking
      const formData = new FormData();
      formData.append("batchId", batchId);
      formData.append("file", file);

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/advertising/import/upload");

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            const percent = Math.round((event.loaded / event.total) * 100);
            setUploadPercent(percent);
            if (percent === 100) {
              setServerStage("File received. Validating archive & parsing records...");
            }
          }
        };

        xhr.onload = () => {
          if (pollIntervalRef.current) {
            clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = null;
          }

          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const response = JSON.parse(xhr.responseText);
              if (response.success && response.data) {
                setServerStage("Upload completed!");
                setUploadPercent(100);
                setTimeout(() => {
                  setIsUploading(false);
                  onUploadSuccess(response.data);
                }, 500);
                resolve();
              } else {
                reject(new Error(response.message || "Upload failed."));
              }
            } catch {
              reject(new Error("Invalid server response."));
            }
          } else {
            try {
              const errResponse = JSON.parse(xhr.responseText);
              reject(new Error(errResponse.message || `Upload failed with HTTP ${xhr.status}`));
            } catch {
              reject(new Error(`Upload failed with HTTP ${xhr.status}`));
            }
          }
        };

        xhr.onerror = () => {
          if (pollIntervalRef.current) {
            clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = null;
          }
          reject(new Error("Network connection error during upload."));
        };

        xhr.send(formData);
      });
    } catch (err: unknown) {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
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
      {/* Dropzone Area */}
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
        /* Selected File Card */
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

          {/* Upload & Progress Tracker */}
          {isUploading && (
            <div className="space-y-3 pt-2 border-t border-border/60">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  {serverStage || "Processing..."}
                </span>
                <span className="text-muted-foreground font-mono">{uploadPercent}%</span>
              </div>

              {/* Progress Bar */}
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

          {/* Action Button */}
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
                <span>Upload & Stage Rows</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Error Callout */}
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
