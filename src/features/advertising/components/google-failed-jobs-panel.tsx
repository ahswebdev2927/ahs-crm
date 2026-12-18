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
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import {
  formatGoogleDateTime,
  getGoogleErrorOriginBadgeMeta,
  getGoogleJobTypeLabel,
} from "../utils/google-ui";

interface GoogleFailedJobsPanelProps {
  health: GoogleConnectionHealthSnapshot;
  canManage: boolean;
  onRetryTriggered: () => Promise<void>;
}

const BULK_JOB_TYPE_OPTIONS = [
  { value: "all", label: "All Failed Job Types" },
  { value: "google_lead_retrieval", label: "Lead Retrieval" },
  { value: "google_lead_processing", label: "Lead Processing" },
  { value: "google_metadata_sync", label: "Metadata Sync" },
  { value: "google_reconciliation", label: "Lead Reconciliation" },
] as const;

export function GoogleFailedJobsPanel({
  health,
  canManage,
  onRetryTriggered,
}: GoogleFailedJobsPanelProps) {
  const [bulkJobType, setBulkJobType] = React.useState<string>("all");
  const [confirmBulkOpen, setConfirmBulkOpen] = React.useState(false);
  const [retryingJobId, setRetryingJobId] = React.useState<string | null>(null);
  const [isBulkRetrying, setIsBulkRetrying] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "info" | "error";
    message: string;
  } | null>(null);

  const failedJobs = health.jobs.recentFailed ?? [];

  async function handleSingleRetry(jobId: string) {
    setRetryingJobId(jobId);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/jobs/retry", {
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
          message: payload?.message ?? "Failed to retry Google sync job.",
        });
        return;
      }

      setFeedback({
        type: (payload.data?.requeuedCount ?? 0) > 0 ? "success" : "info",
        message: payload.message ?? "Google sync job requeued.",
      });
      await onRetryTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while retrying Google sync job.",
      });
    } finally {
      setRetryingJobId(null);
    }
  }

  async function handleConfirmBulkRetry() {
    setIsBulkRetrying(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/jobs/retry", {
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
          message: payload?.message ?? "Failed to bulk retry Google sync jobs.",
        });
        setConfirmBulkOpen(false);
        return;
      }

      setConfirmBulkOpen(false);
      setFeedback({
        type: (payload.data?.requeuedCount ?? 0) > 0 ? "success" : "info",
        message: payload.message ?? "Eligible failed Google jobs requeued.",
      });
      await onRetryTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while bulk retrying Google sync jobs.",
      });
      setConfirmBulkOpen(false);
    } finally {
      setIsBulkRetrying(false);
    }
  }

  return (
    <Card className="border-border/80 shadow-2xs">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <span>Failed &amp; Retrying Jobs</span>
              <Badge variant="outline" className="text-[10px]">
                {health.jobs.failed} failed · {health.jobs.retrying} retrying
              </Badge>
            </CardTitle>
            <CardDescription className="text-xs">
              Distinguishes Google OAuth, Google Ads API, and CRM lead processing failures so jobs can be retried safely without duplicates.
            </CardDescription>
          </div>

          {canManage && failedJobs.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={bulkJobType} onValueChange={(v) => setBulkJobType(v ?? "all")}>
                <SelectTrigger className="h-8 w-[180px] text-xs">
                  <SelectValue placeholder="Filter job type" />
                </SelectTrigger>
                <SelectContent>
                  {BULK_JOB_TYPE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs gap-1.5"
                disabled={isBulkRetrying}
                onClick={() => setConfirmBulkOpen(true)}
              >
                <RotateCw className={`h-3.5 w-3.5 ${isBulkRetrying ? "animate-spin" : ""}`} />
                <span>Retry All Eligible</span>
              </Button>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="pt-0 space-y-3">
        {feedback && (
          <Alert variant={feedback.type === "error" ? "destructive" : "default"}>
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : feedback.type === "error" ? (
              <XCircle className="h-4 w-4" />
            ) : (
              <RotateCw className="h-4 w-4" />
            )}
            <AlertDescription className="text-xs">{feedback.message}</AlertDescription>
          </Alert>
        )}

        {failedJobs.length === 0 ? (
          <p className="text-xs text-muted-foreground py-6 text-center">
            No failed or retrying Google integration jobs. All background queues are healthy.
          </p>
        ) : (
          <div className="rounded-md border border-border/80 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">Job Type</TableHead>
                  <TableHead className="text-xs">Origin / Category</TableHead>
                  <TableHead className="text-xs">Status</TableHead>
                  <TableHead className="text-xs">Retries</TableHead>
                  <TableHead className="text-xs">Error</TableHead>
                  <TableHead className="text-xs">Updated</TableHead>
                  {canManage && <TableHead className="text-xs text-right">Action</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {failedJobs.map((job) => {
                  const originMeta = getGoogleErrorOriginBadgeMeta(
                    job.errorOrigin,
                    job.errorCategory
                  );
                  return (
                    <TableRow key={job.id}>
                      <TableCell className="text-xs font-medium whitespace-nowrap">
                        {getGoogleJobTypeLabel(job.jobType)}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge
                            variant={
                              originMeta.severity === "destructive"
                                ? "destructive"
                                : "secondary"
                            }
                            className="text-[10px]"
                          >
                            {originMeta.originLabel}
                          </Badge>
                          <Badge variant="outline" className="text-[10px]">
                            {originMeta.categoryLabel}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge
                          variant={job.status === "failed" ? "destructive" : "outline"}
                          className="text-[10px]"
                        >
                          {job.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">{job.retryCount}</TableCell>
                      <TableCell
                        className="text-xs max-w-[260px] truncate text-muted-foreground"
                        title={job.errorMessage ?? job.errorCode}
                      >
                        {job.errorMessage ?? job.errorCode}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                        {formatGoogleDateTime(job.updatedAt)}
                      </TableCell>
                      {canManage && (
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs gap-1"
                            disabled={retryingJobId === job.id}
                            onClick={() => handleSingleRetry(job.id)}
                          >
                            <RotateCw
                              className={`h-3 w-3 ${retryingJobId === job.id ? "animate-spin" : ""}`}
                            />
                            <span>Retry</span>
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <Dialog open={confirmBulkOpen} onOpenChange={setConfirmBulkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-base">Retry Eligible Google Jobs?</DialogTitle>
            <DialogDescription className="text-xs">
              Up to 25 eligible failed or retrying Google jobs matching{" "}
              <span className="font-medium">
                {BULK_JOB_TYPE_OPTIONS.find((o) => o.value === bulkJobType)?.label}
              </span>{" "}
              will be requeued. Existing CRM leads remain deduplicated.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={isBulkRetrying}
              onClick={() => setConfirmBulkOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="text-xs"
              disabled={isBulkRetrying}
              onClick={handleConfirmBulkRetry}
            >
              {isBulkRetrying ? "Requeuing..." : "Confirm Bulk Retry"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
