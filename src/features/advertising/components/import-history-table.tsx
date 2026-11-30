"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  Search,
  Download,
  Eye,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ImportHistoryItem } from "../schemas/import-history.schema";
import { IMPORT_HISTORY_STATUS_VALUES } from "../schemas/import-history.schema";
import { formatImportDate } from "../utils/format-import-date";

interface ImportHistoryTableProps {
  initialBatches: ImportHistoryItem[];
  initialTotal: number;
  initialPage: number;
  initialTotalPages: number;
  limit?: number;
}

export function ImportStatusBadge({ status }: { status: string }) {
  switch (status) {
    case "staged":
    case "completed":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
          <CheckCircle2 className="h-3 w-3" />
          <span className="capitalize">{status}</span>
        </span>
      );
    case "staging":
    case "processing":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/10 text-blue-600 border border-blue-500/20">
          <Clock className="h-3 w-3 animate-spin" />
          <span className="capitalize">{status}</span>
        </span>
      );
    case "cancelled":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground border border-border">
          <XCircle className="h-3 w-3" />
          <span className="capitalize">{status}</span>
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-destructive/10 text-destructive border border-destructive/20">
          <AlertCircle className="h-3 w-3" />
          <span className="capitalize">{status}</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground border border-border">
          <span className="capitalize">{status}</span>
        </span>
      );
  }
}

export function ImportHistoryTable({
  initialBatches,
  initialTotal,
  initialPage,
  initialTotalPages,
  limit = 15,
}: ImportHistoryTableProps) {
  const [batches, setBatches] = React.useState<ImportHistoryItem[]>(initialBatches);
  const [total, setTotal] = React.useState(initialTotal);
  const [page, setPage] = React.useState(initialPage);
  const [totalPages, setTotalPages] = React.useState(initialTotalPages);
  const [search, setSearch] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const fetchHistory = React.useCallback(
    async (nextPage: number, nextSearch: string, nextStatus: string) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(nextPage),
          limit: String(limit),
        });
        if (nextSearch.trim()) params.set("search", nextSearch.trim());
        if (nextStatus) params.set("status", nextStatus);

        const res = await fetch(`/api/advertising/import/batches?${params.toString()}`);
        const json = await res.json();
        if (!res.ok || !json.status) {
          throw new Error(json.message || "Failed to load import history.");
        }
        setBatches(json.data.batches);
        setTotal(json.data.total);
        setPage(json.data.page);
        setTotalPages(json.data.totalPages);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load import history.");
      } finally {
        setIsLoading(false);
      }
    },
    [limit]
  );

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void fetchHistory(1, search, status);
  };

  const handleStatusChange = (nextStatus: string) => {
    setStatus(nextStatus);
    void fetchHistory(1, search, nextStatus);
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by file name..."
              className="pl-8 h-9 text-xs"
            />
          </div>
          <Button type="submit" variant="outline" size="sm" className="h-9 text-xs" disabled={isLoading}>
            Search
          </Button>
        </form>

        <div className="flex items-center gap-2">
          <label htmlFor="history-status-filter" className="text-xs text-muted-foreground">
            Status:
          </label>
          <select
            id="history-status-filter"
            value={status}
            onChange={(e) => handleStatusChange(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">All statuses</option>
            {IMPORT_HISTORY_STATUS_VALUES.map((val) => (
              <option key={val} value={val} className="capitalize">
                {val}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive flex items-center justify-between">
          <span>{error}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => void fetchHistory(page, search, status)}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Table */}
      {batches.length === 0 ? (
        <div className="border border-border/70 rounded-xl p-10 text-center space-y-2 bg-card">
          <FileSpreadsheet className="h-8 w-8 text-muted-foreground mx-auto opacity-60" />
          <p className="text-sm font-medium text-foreground">No import batches found</p>
          <p className="text-xs text-muted-foreground">
            {search || status
              ? "Try clearing your search or status filter."
              : "Upload a CSV or Excel spreadsheet on the Import Leads page to get started."}
          </p>
        </div>
      ) : (
        <div className="border border-border rounded-xl overflow-hidden bg-card">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/50 border-b border-border/80 font-medium text-muted-foreground">
                <tr>
                  <th className="py-2.5 px-4">File Name</th>
                  <th className="py-2.5 px-4">Imported By</th>
                  <th className="py-2.5 px-4">Upload Date</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                  <th className="py-2.5 px-3 text-right">Imported</th>
                  <th className="py-2.5 px-3 text-right">Duplicates</th>
                  <th className="py-2.5 px-3 text-right">Invalid</th>
                  <th className="py-2.5 px-3 text-right">Failed</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {batches.map((batch) => {
                  const hasErrors = batch.invalidCount + batch.runtimeFailedCount > 0;
                  return (
                    <tr key={batch.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 px-4 font-medium text-foreground max-w-[220px] truncate">
                        <Link
                          href={`/advertising/import/history/${batch.id}`}
                          className="hover:text-primary hover:underline"
                          title={batch.fileName}
                        >
                          {batch.fileName}
                        </Link>
                      </td>
                      <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                        {batch.creatorName || batch.creatorEmail || "System"}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                        {formatImportDate(batch.createdAt)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono">{batch.totalRows}</td>
                      <td className="py-3 px-3 text-right font-mono text-emerald-600 dark:text-emerald-400">
                        {batch.importedCount}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-amber-600 dark:text-amber-400">
                        {batch.duplicateCount}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-orange-600 dark:text-orange-400">
                        {batch.invalidCount}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-destructive">
                        {batch.runtimeFailedCount}
                      </td>
                      <td className="py-3 px-4">
                        <ImportStatusBadge status={batch.status} />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Link href={`/advertising/import/history/${batch.id}`}>
                            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1">
                              <Eye className="h-3.5 w-3.5" />
                              <span>Inspect</span>
                            </Button>
                          </Link>
                          {hasErrors && (
                            <a
                              href={`/api/advertising/import/batches/${batch.id}/error-report`}
                              download
                            >
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs gap-1"
                                title="Download CSV error report"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>Errors</span>
                              </Button>
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between px-4 py-3 border-t border-border/70 bg-muted/20 text-xs text-muted-foreground">
            <span>
              Showing page {page} of {totalPages} ({total} total {total === 1 ? "batch" : "batches"})
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={page <= 1 || isLoading}
                onClick={() => void fetchHistory(page - 1, search, status)}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Previous</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={page >= totalPages || isLoading}
                onClick={() => void fetchHistory(page + 1, search, status)}
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
