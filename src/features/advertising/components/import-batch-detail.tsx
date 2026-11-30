"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Download,
  RefreshCw,
  Search,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import type {
  ImportBatchDetail,
  ImportRowInspectionFilter,
  ImportRowInspectionItem,
} from "../schemas/import-history.schema";
import { ImportStatusBadge } from "./import-history-table";
import { formatImportDate } from "../utils/format-import-date";

interface ImportBatchDetailViewProps {
  initialBatch: ImportBatchDetail;
  initialRows: ImportRowInspectionItem[];
  initialTotalRows: number;
  initialTotalPages: number;
}

const FILTER_TABS: Array<{ value: ImportRowInspectionFilter; label: string }> = [
  { value: "all", label: "All Rows" },
  { value: "imported", label: "Imported" },
  { value: "duplicate", label: "Duplicates" },
  { value: "invalid", label: "Invalid" },
  { value: "failed", label: "Failed" },
];

export function ImportBatchDetailView({
  initialBatch,
  initialRows,
  initialTotalRows,
  initialTotalPages,
}: ImportBatchDetailViewProps) {
  const [batch, setBatch] = React.useState(initialBatch);
  const [rows, setRows] = React.useState(initialRows);
  const [total, setTotal] = React.useState(initialTotalRows);
  const [page, setPage] = React.useState(1);
  const [totalPages, setTotalPages] = React.useState(initialTotalPages);
  const [filter, setFilter] = React.useState<ImportRowInspectionFilter>("all");
  const [search, setSearch] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [isRetrying, setIsRetrying] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const fetchRows = React.useCallback(
    async (
      nextPage: number,
      nextFilter: ImportRowInspectionFilter,
      nextSearch: string
    ) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(nextPage),
          limit: "25",
          filter: nextFilter,
        });
        if (nextSearch.trim()) params.set("search", nextSearch.trim());

        const res = await fetch(
          `/api/advertising/import/batches/${batch.id}/rows?${params.toString()}`
        );
        const json = await res.json();
        if (!res.ok || !json.status) {
          throw new Error(json.message || "Failed to load batch rows.");
        }
        setRows(json.data.rows);
        setTotal(json.data.total);
        setPage(json.data.page);
        setTotalPages(json.data.totalPages);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load batch rows.");
      } finally {
        setIsLoading(false);
      }
    },
    [batch.id]
  );

  const handleRetryFailed = async () => {
    setIsRetrying(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/advertising/import/batches/${batch.id}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok || !json.status) {
        throw new Error(json.message || "Failed to start retry.");
      }
      setFeedback("Retry queued. Refreshing batch status...");
      const detailRes = await fetch(`/api/advertising/import/batches/${batch.id}`);
      const detailJson = await detailRes.json();
      if (detailRes.ok && detailJson.status && detailJson.data?.batch) {
        setBatch(detailJson.data.batch);
      }
      await fetchRows(page, filter, search);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to retry failed rows.");
    } finally {
      setIsRetrying(false);
    }
  };

  const hasErrorReportRows = batch.invalidCount + batch.runtimeFailedCount > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/advertising/import/history"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Import History</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              {batch.fileName}
            </h2>
            <ImportStatusBadge status={batch.status} />
          </div>
          <p className="text-xs text-muted-foreground">
            Uploaded by {batch.creatorName || batch.creatorEmail || "System"} on{" "}
            {formatImportDate(batch.createdAt)}
            {batch.selectedSheet ? ` • Sheet: ${batch.selectedSheet}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {batch.retryableFailedCount > 0 &&
            (batch.status === "completed" || batch.status === "failed") && (
              <Button
                variant="outline"
                size="sm"
                className="h-9 text-xs gap-1.5"
                disabled={isRetrying}
                onClick={() => void handleRetryFailed()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRetrying ? "animate-spin" : ""}`} />
                <span>Retry Failed ({batch.retryableFailedCount})</span>
              </Button>
            )}

          {hasErrorReportRows && (
            <a href={`/api/advertising/import/batches/${batch.id}/error-report`} download>
              <Button size="sm" className="h-9 text-xs gap-1.5">
                <Download className="h-3.5 w-3.5" />
                <span>Download Error Report (CSV)</span>
              </Button>
            </a>
          )}
        </div>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <Card className="border-border/80">
          <CardContent className="p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Total Rows
            </div>
            <div className="text-xl font-bold font-mono mt-1">{batch.totalRows}</div>
          </CardContent>
        </Card>
        <Card className="border-border/80">
          <CardContent className="p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Imported
            </div>
            <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
              {batch.importedCount}
            </div>
          </CardContent>
        </Card>
        <Card className="border-border/80">
          <CardContent className="p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Duplicates
            </div>
            <div className="text-xl font-bold font-mono text-amber-600 dark:text-amber-400 mt-1">
              {batch.duplicateCount}
            </div>
          </CardContent>
        </Card>
        <Card className="border-border/80">
          <CardContent className="p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Invalid
            </div>
            <div className="text-xl font-bold font-mono text-orange-600 dark:text-orange-400 mt-1">
              {batch.invalidCount}
            </div>
          </CardContent>
        </Card>
        <Card className="border-border/80">
          <CardContent className="p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Failed
            </div>
            <div className="text-xl font-bold font-mono text-destructive mt-1">
              {batch.runtimeFailedCount}
            </div>
          </CardContent>
        </Card>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
          {error}
        </div>
      )}

      {/* Row Filter Tabs + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_TABS.map((tab) => (
            <Button
              key={tab.value}
              type="button"
              size="sm"
              variant={filter === tab.value ? "default" : "outline"}
              className="h-8 text-xs"
              onClick={() => {
                setFilter(tab.value);
                void fetchRows(1, tab.value, search);
              }}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchRows(1, filter, search);
          }}
          className="flex items-center gap-2 max-w-sm w-full"
        >
          <div className="relative flex-1">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search row data or errors..."
              className="pl-8 h-8 text-xs"
            />
          </div>
          <Button type="submit" variant="outline" size="sm" className="h-8 text-xs" disabled={isLoading}>
            Filter
          </Button>
        </form>
      </div>

      {/* Row Table */}
      <div className="border border-border rounded-xl overflow-hidden bg-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50 border-b border-border/80 font-medium text-muted-foreground">
              <tr>
                <th className="py-2.5 px-4">Source Row</th>
                <th className="py-2.5 px-4">Lead Data Preview</th>
                <th className="py-2.5 px-4">Outcome</th>
                <th className="py-2.5 px-4">Rejection / Error Reasons</th>
                <th className="py-2.5 px-4 text-right">CRM Lead</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-muted-foreground">
                    No rows match the selected filter.
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const previewEntries = Object.entries(row.rawData).slice(0, 3);
                  const reasons = [
                    ...row.validationErrors.map((e) =>
                      e.field ? `${e.field}: ${e.message}` : e.message
                    ),
                    ...(row.errorMessage ? [row.errorMessage] : []),
                  ];
                  return (
                    <tr key={row.id} className="hover:bg-muted/25 align-top">
                      <td className="py-3 px-4 font-mono whitespace-nowrap">
                        <span className="text-muted-foreground">{row.sheetName}</span> #
                        {row.rowNumber}
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        <div className="space-y-0.5">
                          {previewEntries.map(([k, v]) => (
                            <div key={k} className="truncate">
                              <span className="text-muted-foreground">{k}:</span>{" "}
                              <span className="text-foreground">{v || "—"}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex flex-col gap-1">
                          <ImportStatusBadge status={row.status} />
                          {row.disposition && (
                            <span className="text-[10px] text-muted-foreground capitalize">
                              Rule: {row.disposition}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-sm">
                        {reasons.length > 0 ? (
                          <ul className="list-disc pl-4 space-y-0.5 text-destructive">
                            {reasons.map((r, idx) => (
                              <li key={idx}>{r}</li>
                            ))}
                          </ul>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {row.crmLeadId ? (
                          <Link
                            href={`/sales/leads?leadId=${row.crmLeadId}`}
                            className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                          >
                            <span>View Lead</span>
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t border-border/70 bg-muted/20 text-xs text-muted-foreground">
          <span>
            Page {page} of {totalPages} ({total} matching {total === 1 ? "row" : "rows"})
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={page <= 1 || isLoading}
              onClick={() => void fetchRows(page - 1, filter, search)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Previous</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={page >= totalPages || isLoading}
              onClick={() => void fetchRows(page + 1, filter, search)}
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
