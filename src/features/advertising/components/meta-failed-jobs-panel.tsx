"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertTriangle, CheckCircle2, RotateCw, XCircle } from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import {
  formatMetaDateTime,
  getMetaJobTypeLabel,
  sumMetaJobStatusCounts,
} from "../utils/meta-ui";

interface MetaFailedJobsPanelProps {
  health: MetaIntegrationHealthSnapshot;
  canManage: boolean;
  onRetryTriggered: () => Promise<void>;
}

const BULK_JOB_TYPE_OPTIONS = [
  { value: "all", label: "All Failed Job Types" },
  { value: "meta_lead_retrieval", label: "Lead Retrieval" },
  { value: "meta_lead_processing", label: "Lead Processing" },
  { value: "meta_metadata_sync", label: "Metadata Sync" },
  { value: "meta_reconciliation", label: "Lead Reconciliation" },
] as const;

export function MetaFailedJobsPanel({
  health,
  canManage,
  onRetryTriggered,
}: MetaFailedJobsPanelProps) {
  const [bulkJobType, setBulkJobType] = React.useState<string>("all");
  const [confirmBulkOpen, setConfirmBulkOpen] = React.useState(false);
  const [retryingJobId, setRetryingJobId] = React.useState<string | null>(null);
  const [isBulkRetrying, setIsBulkRetrying] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "info" | "error";
    message: string;
  } | null>(null);

  const totals = sumMetaJobStatusCounts(health.jobs.countsByType);
  const failedJobs = health.jobs.recentFailedJobs ?? [];

  async function handleSingleRetry(jobId: string) {
    setRetryingJobId(jobId);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/meta/jobs/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "single",
          jobId,
          runImmediately: true,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: { requeuedCount?: number };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to retry Meta sync job.",
        });
        return;
      }

      setFeedback({
        type: (payload.data?.requeuedCount ?? 0) > 0 ? "success" : "info",
        message: payload.message ?? "Meta sync job requeued.",
      });
      await onRetryTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while retrying Meta sync job.",
      });
    } finally {
      setRetryingJobId(null);
    }
  }

  async function handleConfirmBulkRetry() {
    setIsBulkRetrying(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/meta/jobs/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "bulk",
          jobType: bulkJobType === "all" ? undefined : bulkJobType,
          limit: 25,
          runImmediately: false,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: { requeuedCount?: number };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to bulk retry Meta sync jobs.",
        });
        setConfirmBulkOpen(false);
        return;
      }

      setConfirmBulkOpen(false);
      setFeedback({
        type: (payload.data?.requeuedCount ?? 0) > 0 ? "success" : "info",
        message: payload.message ?? "Eligible failed jobs requeued.",
      });
      await onRetryTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while bulk retrying Meta sync jobs.",
      });
      setConfirmBulkOpen(false);
    } finally {
      setIsBulkRetrying(false);
    }
  }

  return (
    <>
      <Card className="border-border/80 shadow-2xs">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-primary" />
                <span>Background Jobs &amp; Failed Job Recovery</span>
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Track queued, running, completed, and failed Meta ingestion jobs and retry recoverable failures.
              </CardDescription>
            </div>

            {canManage && failedJobs.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Select
                  value={bulkJobType}
                  onValueChange={(val) => {
                    if (val) setBulkJobType(val);
                  }}
                >
                  <SelectTrigger className="h-8 w-[170px] text-xs">
                    <SelectValue placeholder="Filter job type" />
                  </SelectTrigger>
                  <SelectContent>
                    {BULK_JOB_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1.5"
                  disabled={isBulkRetrying}
                  onClick={() => setConfirmBulkOpen(true)}
                >
                  <RotateCw className={`h-3.5 w-3.5 ${isBulkRetrying ? "animate-spin" : ""}`} />
                  <span>Bulk Retry</span>
                </Button>
              </div>
            )}
          </div>

          {/* Job Queue Status Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">Queued</div>
              <div className="text-base font-bold text-foreground">{totals.pending}</div>
            </div>
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">Running</div>
              <div className="text-base font-bold text-blue-600 dark:text-blue-400">
                {totals.running}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">Completed</div>
              <div className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                {totals.completed}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">Failed</div>
              <div
                className={`text-base font-bold ${
                  totals.failed > 0 ? "text-destructive" : "text-foreground"
                }`}
              >
                {totals.failed}
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {feedback && (
            <Alert
              variant={feedback.type === "error" ? "destructive" : "default"}
              className={
                feedback.type === "success"
                  ? "border-emerald-500/40 bg-emerald-500/10 py-2.5"
                  : "py-2.5"
              }
            >
              {feedback.type === "error" ? (
                <XCircle className="h-4 w-4" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <AlertDescription className="text-xs">{feedback.message}</AlertDescription>
            </Alert>
          )}

          {failedJobs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/80 bg-muted/10 p-6 text-center text-xs text-muted-foreground">
              No failed Meta jobs. All recent webhook, sync, and reconciliation tasks completed cleanly.
            </div>
          ) : (
            <div className="rounded-md border border-border/80 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Job Type</TableHead>
                    <TableHead className="text-xs">Retries</TableHead>
                    <TableHead className="text-xs">Error Code</TableHead>
                    <TableHead className="text-xs">Error Details</TableHead>
                    <TableHead className="text-xs">Updated</TableHead>
                    {canManage && <TableHead className="text-xs text-right">Action</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {failedJobs.map((job) => (
                    <TableRow key={job.id}>
                      <TableCell className="text-xs font-medium whitespace-nowrap">
                        {getMetaJobTypeLabel(job.jobType)}
                      </TableCell>
                      <TableCell className="text-xs">{job.retryCount}</TableCell>
                      <TableCell className="text-xs">
                        {job.lastErrorCode ? (
                          <Badge variant="outline" className="text-[10px] font-mono">
                            {job.lastErrorCode}
                          </Badge>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-xs max-w-[300px] truncate" title={job.errorMessage ?? ""}>
                        {job.errorMessage ?? "Unknown error"}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                        {formatMetaDateTime(job.updatedAt)}
                      </TableCell>
                      {canManage && (
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs gap-1"
                            disabled={retryingJobId === job.id || isBulkRetrying}
                            onClick={() => void handleSingleRetry(job.id)}
                          >
                            <RotateCw
                              className={`h-3 w-3 ${retryingJobId === job.id ? "animate-spin" : ""}`}
                            />
                            <span>{retryingJobId === job.id ? "Retrying..." : "Retry"}</span>
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirmBulkOpen} onOpenChange={setConfirmBulkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Bulk Retry Failed Meta Jobs?</DialogTitle>
            <DialogDescription>
              This will requeue up to 25 eligible failed jobs
              {bulkJobType !== "all" ? ` of type "${getMetaJobTypeLabel(bulkJobType)}"` : ""} for
              background processing. All retry actions are recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmBulkOpen(false)}
              disabled={isBulkRetrying}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void handleConfirmBulkRetry()}
              disabled={isBulkRetrying}
            >
              {isBulkRetrying ? "Requeuing..." : "Confirm Bulk Retry"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
