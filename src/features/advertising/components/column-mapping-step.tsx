"use client";

import * as React from "react";
import {
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  RotateCcw,
  Trash2,
  Columns3,
  Tag,
} from "lucide-react";
import {
  CRM_FIELD_DEFINITIONS,
  type CrmFieldGroup,
} from "../services/column-mapping.service";
import type {
  ColumnMappingConfig,
  MappableCrmField,
} from "../schemas/column-mapping.schema";

interface SampleRow {
  rowNumber: number;
  sheetName: string;
  data: Record<string, string>;
}

interface MappingContextResponse {
  batch: {
    id: string;
    fileName: string;
    fileSize: number;
    selectedSheet: string | null;
    headerRowNumber: number | null;
    totalRows: number;
    status: string;
  };
  headers: string[];
  sampleRows: SampleRow[];
  savedMapping: ColumnMappingConfig | null;
  suggestedMapping: Record<string, MappableCrmField>;
}

interface ColumnMappingStepProps {
  batchId: string;
  onCancelBatch: () => Promise<void>;
  isCancelling: boolean;
  onMappingSaved: (config: ColumnMappingConfig) => void;
}

const FIELD_GROUPS: CrmFieldGroup[] = [
  "Required",
  "Contact & Company",
  "Location",
  "Details",
  "Attribution",
];

export function ColumnMappingStep({
  batchId,
  onCancelBatch,
  isCancelling,
  onMappingSaved,
}: ColumnMappingStepProps) {
  const [context, setContext] = React.useState<MappingContextResponse | null>(null);
  const [mappings, setMappings] = React.useState<Record<string, MappableCrmField>>({});
  const [defaultCampaignName, setDefaultCampaignName] = React.useState("");
  const [defaultSourceDetails, setDefaultSourceDetails] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  const fetchMappingContext = React.useCallback(async () => {
    const res = await fetch(`/api/advertising/import/batches/${batchId}/mapping`, {
      method: "GET",
    });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.message || "Failed to load column mapping context.");
    }
    return json.data as MappingContextResponse;
  }, [batchId]);

  const applyLoadedContext = React.useCallback((data: MappingContextResponse) => {
    setContext(data);
    if (data.savedMapping) {
      setMappings(data.savedMapping.mappings || {});
      setDefaultCampaignName(data.savedMapping.defaults?.campaignName || "");
      setDefaultSourceDetails(data.savedMapping.defaults?.sourceDetails || "");
    } else {
      setMappings(data.suggestedMapping || {});
      setDefaultCampaignName("");
      setDefaultSourceDetails("");
    }
  }, []);

  const handleRetryLoad = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await fetchMappingContext();
      applyLoadedContext(data);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : "Failed to load spreadsheet headers.");
    } finally {
      setIsLoading(false);
    }
  };

  React.useEffect(() => {
    let active = true;
    fetchMappingContext()
      .then((data) => {
        if (!active) return;
        applyLoadedContext(data);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load spreadsheet headers.");
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [fetchMappingContext, applyLoadedContext]);

  const handleFieldChange = (header: string, value: string) => {
    setSaveError(null);
    setMappings((prev) => {
      const next = { ...prev };
      if (!value) {
        delete next[header];
      } else {
        next[header] = value as MappableCrmField;
      }
      return next;
    });
  };

  const handleResetToAutoDetect = () => {
    if (!context) return;
    setSaveError(null);
    setMappings(context.suggestedMapping || {});
  };

  const handleClearAll = () => {
    setSaveError(null);
    setMappings({});
  };

  // Compute readiness & assigned targets
  const assignedTargets = new Set(Object.values(mappings));
  const hasName = assignedTargets.has("name") || assignedTargets.has("firstName");
  const hasPhone = assignedTargets.has("phone");
  const isReady = hasName && hasPhone;
  const mappedCount = Object.keys(mappings).length;

  const handleSaveAndContinue = async () => {
    if (!isReady || isSaving) return;
    setSaveError(null);
    setIsSaving(true);

    const payload: ColumnMappingConfig = {
      mappings,
      defaults:
        defaultCampaignName.trim() || defaultSourceDetails.trim()
          ? {
              ...(defaultCampaignName.trim() ? { campaignName: defaultCampaignName.trim() } : {}),
              ...(defaultSourceDetails.trim() ? { sourceDetails: defaultSourceDetails.trim() } : {}),
            }
          : undefined,
    };

    try {
      const res = await fetch(`/api/advertising/import/batches/${batchId}/mapping`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || "Failed to save column mapping.");
      }
      onMappingSaved(payload);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Failed to save column mapping.");
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="border border-border rounded-xl bg-card p-10 flex flex-col items-center justify-center gap-3 text-xs text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
        <span>Loading staged columns and sample rows...</span>
      </div>
    );
  }

  if (loadError || !context) {
    return (
      <div className="border border-destructive/20 rounded-xl bg-destructive/5 p-6 space-y-4">
        <div className="flex items-start gap-3 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">Unable to load column mapping</p>
            <p>{loadError || "Staged batch context could not be retrieved."}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRetryLoad}
            className="px-3.5 py-1.5 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={onCancelBatch}
            disabled={isCancelling}
            className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
          >
            Discard Batch
          </button>
        </div>
      </div>
    );
  }

  if (context.headers.length === 0) {
    return (
      <div className="border border-border rounded-xl bg-card p-6 space-y-4 text-xs">
        <p className="font-semibold text-foreground">No columns found in staged batch</p>
        <p className="text-muted-foreground">
          This staged batch does not contain any column headers. Discard the batch and upload a valid spreadsheet.
        </p>
        <button
          type="button"
          onClick={onCancelBatch}
          disabled={isCancelling}
          className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground"
        >
          Discard Batch
        </button>
      </div>
    );
  }

  return (
    <div className="border border-border rounded-xl bg-card p-5 sm:p-6 space-y-6">
      {/* Header & Batch Context */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Columns3 className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground">Map Spreadsheet Columns</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              <span className="font-medium text-foreground">{context.batch.fileName}</span> •{" "}
              {context.batch.selectedSheet || "CSV"} • {context.batch.totalRows} staged rows
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleResetToAutoDetect}
            disabled={isSaving}
            className="px-2.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-foreground flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Auto-detect</span>
          </button>
          <button
            type="button"
            onClick={handleClearAll}
            disabled={isSaving || mappedCount === 0}
            className="px-2.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Required Fields Readiness Bar */}
      <div className="p-3.5 rounded-lg border border-border/80 bg-muted/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-medium text-muted-foreground">Required fields:</span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium ${
              hasName
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "bg-amber-500/10 text-amber-700 dark:text-amber-400"
            }`}
          >
            {hasName ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
            Name (or First Name)
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium ${
              hasPhone
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "bg-amber-500/10 text-amber-700 dark:text-amber-400"
            }`}
          >
            {hasPhone ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
            Phone
          </span>
        </div>
        <span className="text-muted-foreground">
          {mappedCount} of {context.headers.length} columns mapped
        </span>
      </div>

      {/* Mapping Table (Desktop) */}
      <div className="hidden md:block overflow-x-auto border border-border rounded-lg">
        <table className="w-full text-xs text-left">
          <thead className="bg-muted/50 border-b border-border text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-semibold w-1/4">Spreadsheet Column</th>
              <th className="px-4 py-2.5 font-semibold w-1/3">Sample Values</th>
              <th className="px-4 py-2.5 font-semibold w-1/3">CRM Lead Field</th>
              <th className="px-4 py-2.5 font-semibold text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {context.headers.map((header) => {
              const selectedTarget = mappings[header] || "";
              const isAutoSuggested =
                Boolean(selectedTarget) && context.suggestedMapping[header] === selectedTarget;
              const samples = context.sampleRows
                .map((r) => r.data[header])
                .filter((val) => val !== undefined && val !== null && String(val).trim() !== "")
                .slice(0, 3);

              return (
                <tr key={header} className="hover:bg-muted/20 transition-colors">
                  <td className="px-4 py-3 font-mono font-medium text-foreground align-top">
                    {header}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground align-top">
                    {samples.length > 0 ? (
                      <div className="space-y-0.5">
                        {samples.map((val, idx) => (
                          <div key={idx} className="truncate max-w-[240px]">
                            {val}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="opacity-50 italic">No sample data</span>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <select
                      aria-label={`Map column ${header}`}
                      value={selectedTarget}
                      disabled={isSaving}
                      onChange={(e) => handleFieldChange(header, e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background text-foreground text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                      <option value="">— Do not import (ignore) —</option>
                      {FIELD_GROUPS.map((group) => (
                        <optgroup key={group} label={group}>
                          {CRM_FIELD_DEFINITIONS.filter((f) => f.group === group).map((field) => {
                            const isUsedElsewhere =
                              assignedTargets.has(field.key) && selectedTarget !== field.key;
                            return (
                              <option
                                key={field.key}
                                value={field.key}
                                disabled={isUsedElsewhere}
                              >
                                {field.label}
                                {field.required ? " *" : ""}
                                {isUsedElsewhere ? " (already mapped)" : ""}
                              </option>
                            );
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                    {selectedTarget ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary font-medium text-[11px]">
                        {isAutoSuggested && <Sparkles className="h-3 w-3" />}
                        {isAutoSuggested ? "Auto-mapped" : "Mapped"}
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-[11px]">
                        Ignored
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mapping Cards (Mobile) */}
      <div className="md:hidden space-y-3">
        {context.headers.map((header) => {
          const selectedTarget = mappings[header] || "";
          const samples = context.sampleRows
            .map((r) => r.data[header])
            .filter((val) => val !== undefined && val !== null && String(val).trim() !== "")
            .slice(0, 2);

          return (
            <div key={header} className="p-3.5 rounded-lg border border-border bg-background space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-foreground truncate">{header}</span>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full ${
                    selectedTarget
                      ? "bg-primary/10 text-primary font-medium"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {selectedTarget ? "Mapped" : "Ignored"}
                </span>
              </div>
              {samples.length > 0 && (
                <p className="text-[11px] text-muted-foreground truncate">
                  e.g. {samples.join(", ")}
                </p>
              )}
              <select
                aria-label={`Map column ${header}`}
                value={selectedTarget}
                disabled={isSaving}
                onChange={(e) => handleFieldChange(header, e.target.value)}
                className="w-full px-2.5 py-2 rounded-md border border-border bg-background text-foreground text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">— Do not import (ignore) —</option>
                {FIELD_GROUPS.map((group) => (
                  <optgroup key={group} label={group}>
                    {CRM_FIELD_DEFINITIONS.filter((f) => f.group === group).map((field) => {
                      const isUsedElsewhere =
                        assignedTargets.has(field.key) && selectedTarget !== field.key;
                      return (
                        <option key={field.key} value={field.key} disabled={isUsedElsewhere}>
                          {field.label}
                          {field.required ? " *" : ""}
                          {isUsedElsewhere ? " (already mapped)" : ""}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </div>
          );
        })}
      </div>

      {/* Optional Batch-Level Attribution Defaults */}
      <div className="p-4 rounded-lg border border-border/80 bg-muted/20 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Tag className="h-3.5 w-3.5 text-primary" />
          <span>Optional Batch Attribution Defaults</span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Applied to rows where Campaign Name or Source Details are not mapped or left blank in the spreadsheet.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="default-campaign-name" className="text-[11px] font-medium text-foreground">
              Default Campaign Name
            </label>
            <input
              id="default-campaign-name"
              type="text"
              value={defaultCampaignName}
              disabled={isSaving}
              onChange={(e) => setDefaultCampaignName(e.target.value)}
              placeholder="e.g., Q4 Residential Solar Expo"
              className="w-full px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="default-source-details" className="text-[11px] font-medium text-foreground">
              Default Source Details
            </label>
            <input
              id="default-source-details"
              type="text"
              value={defaultSourceDetails}
              disabled={isSaving}
              onChange={(e) => setDefaultSourceDetails(e.target.value)}
              placeholder="e.g., Trade Show Spreadsheet"
              className="w-full px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
        </div>
      </div>

      {/* Save Validation Error */}
      {saveError && (
        <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive flex items-center gap-2 text-xs">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-border/60">
        <button
          type="button"
          onClick={onCancelBatch}
          disabled={isCancelling || isSaving}
          className="px-3.5 py-2 text-xs font-medium border border-border rounded-lg hover:bg-muted text-muted-foreground transition-colors"
        >
          {isCancelling ? "Cancelling..." : "Cancel Import"}
        </button>

        <button
          type="button"
          onClick={handleSaveAndContinue}
          disabled={!isReady || isSaving || isCancelling}
          className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          {isSaving ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Saving Mapping...</span>
            </>
          ) : (
            <>
              <span>Save & Continue to Validation</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>
    </div>
  );
}
