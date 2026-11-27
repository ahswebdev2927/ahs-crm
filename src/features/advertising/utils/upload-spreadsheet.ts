import { FILE_UPLOAD_CONFIG } from "../constants";
import type { InspectResult } from "../services/file-parser.service";

export interface UploadSuccessData {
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
  status: string;
}

export interface UploadProgressCallbacks {
  onStageChange?: (stage: string) => void;
  onUploadPercent?: (percent: number) => void;
  onChunkProgress?: (progress: { current: number; total: number; stagedRows: number }) => void;
  signal?: AbortSignal;
}

/**
 * Inspects a spreadsheet file on the server without staging any rows.
 */
export async function inspectSpreadsheetFile(file: File, signal?: AbortSignal): Promise<InspectResult> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch("/api/advertising/import/inspect", {
    method: "POST",
    body: formData,
    signal,
  });

  const json = await res.json();
  if (!res.ok || !json.success || !json.data) {
    throw new Error(json.message || "Failed to inspect spreadsheet.");
  }

  return json.data as InspectResult;
}

/**
 * Initializes a draft import batch and uploads + stages the selected worksheet with live progress.
 */
export async function uploadAndStageSpreadsheetFile(
  file: File,
  options: { selectedSheet?: string; headerRowNumber?: number },
  callbacks: UploadProgressCallbacks = {}
): Promise<UploadSuccessData> {
  callbacks.onStageChange?.("Initializing upload session...");

  const initRes = await fetch("/api/advertising/import/batches/init", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fileName: file.name,
      fileSize: file.size,
    }),
    signal: callbacks.signal,
  });

  if (!initRes.ok) {
    const errorJson = await initRes.json();
    throw new Error(errorJson.message || "Failed to initialize import session.");
  }

  const initData = await initRes.json();
  const batchId: string = initData.data.batchId;

  let isPolling = false;
  const pollInterval = setInterval(async () => {
    if (isPolling) return;
    isPolling = true;
    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/progress`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = await res.json();
      if (json.success && json.data) {
        const { status, stage, currentChunk, totalChunks, stagedRows } = json.data;
        if (stage) callbacks.onStageChange?.(stage);
        if (totalChunks > 0) {
          callbacks.onChunkProgress?.({ current: currentChunk, total: totalChunks, stagedRows });
        }
        if (status === "staged" || status === "failed" || status === "cancelled") {
          clearInterval(pollInterval);
        }
      }
    } catch {
      // Ignore transient polling errors
    } finally {
      isPolling = false;
    }
  }, FILE_UPLOAD_CONFIG.POLLING_INTERVAL_MS);

  const formData = new FormData();
  formData.append("batchId", batchId);
  formData.append("file", file);
  if (options.selectedSheet) {
    formData.append("selectedSheet", options.selectedSheet);
  }
  if (options.headerRowNumber !== undefined) {
    formData.append("headerRowNumber", String(options.headerRowNumber));
  }

  try {
    const data = await new Promise<UploadSuccessData>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/advertising/import/upload");

      if (callbacks.signal) {
        callbacks.signal.addEventListener("abort", () => xhr.abort(), { once: true });
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          const percent = Math.round((event.loaded / event.total) * 100);
          callbacks.onUploadPercent?.(percent);
          if (percent === 100) {
            callbacks.onStageChange?.("File received. Validating archive & parsing records...");
          }
        }
      };

      xhr.onload = () => {
        clearInterval(pollInterval);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const response = JSON.parse(xhr.responseText);
            if (response.success && response.data) {
              callbacks.onStageChange?.("Upload completed!");
              callbacks.onUploadPercent?.(100);
              resolve(response.data as UploadSuccessData);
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
        clearInterval(pollInterval);
        reject(new Error("Network connection error during upload."));
      };

      xhr.onabort = () => {
        clearInterval(pollInterval);
        reject(new Error("Upload cancelled."));
      };

      xhr.send(formData);
    });

    return data;
  } finally {
    clearInterval(pollInterval);
  }
}
