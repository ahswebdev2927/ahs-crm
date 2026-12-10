"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Bell, FolderSync, History, RotateCcw } from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import { MetaFailedJobsPanel } from "./meta-failed-jobs-panel";
import { formatMetaDateTime, getMetaJobTypeLabel } from "../utils/meta-ui";

interface MetaActivityTabProps {
  health: MetaIntegrationHealthSnapshot;
  webhookSummary: MetaWebhookSummaryData | null;
  canManage: boolean;
  onRetryTriggered: () => Promise<void>;
}

function RunStatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  if (normalized === "completed" || normalized === "processed") {
    return (
      <Badge className="bg-emerald-500/15 text-emerald-700 border-emerald-500/30 text-[10px]">
        {status}
      </Badge>
    );
  }
  if (normalized === "failed") {
    return (
      <Badge variant="destructive" className="text-[10px]">
        failed
      </Badge>
    );
  }
  if (normalized === "running" || normalized === "pending" || normalized === "queued" || normalized === "retrying") {
    return (
      <Badge className="bg-blue-500/15 text-blue-700 border-blue-500/30 text-[10px]">
        {status}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      {status}
    </Badge>
  );
}

export function MetaActivityTab({
  health,
  webhookSummary,
  canManage,
  onRetryTriggered,
}: MetaActivityTabProps) {
  const activity = health.activity ?? {
    metadataSyncRuns: [],
    reconciliationRuns: [],
    webhookEvents: [],
    recoveryJobs: [],
  };

  return (
    <div className="space-y-4">
      {/* Failed Jobs & Recovery */}
      <MetaFailedJobsPanel
        health={health}
        canManage={canManage}
        onRetryTriggered={onRetryTriggered}
      />

      {/* Metadata Sync History & Lead Reconciliation History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <FolderSync className="h-4 w-4 text-primary" />
              <span>Metadata Sync History</span>
            </CardTitle>
            <CardDescription className="text-xs">
              Latest 15 campaign, ad set, ad, and form synchronization runs.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {activity.metadataSyncRuns.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No metadata synchronization runs recorded yet.
              </p>
            ) : (
              <div className="rounded-md border border-border/80 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Timestamp</TableHead>
                      <TableHead className="text-xs">Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activity.metadataSyncRuns.map((run) => (
                      <TableRow key={run.id}>
                        <TableCell className="text-xs">
                          <RunStatusBadge status={run.status} />
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {formatMetaDateTime(run.completedAt ?? run.startedAt ?? run.createdAt)}
                        </TableCell>
                        <TableCell className="text-xs max-w-[220px] truncate text-muted-foreground" title={run.errorMessage ?? ""}>
                          {run.errorMessage ?? "Completed"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <RotateCcw className="h-4 w-4 text-primary" />
              <span>Lead Reconciliation History</span>
            </CardTitle>
            <CardDescription className="text-xs">
              Latest 15 scheduled and manual lead recovery reconciliation runs.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {activity.reconciliationRuns.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No lead reconciliation runs recorded yet.
              </p>
            ) : (
              <div className="rounded-md border border-border/80 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Timestamp</TableHead>
                      <TableHead className="text-xs">Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activity.reconciliationRuns.map((run) => (
                      <TableRow key={run.id}>
                        <TableCell className="text-xs">
                          <RunStatusBadge status={run.status} />
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {formatMetaDateTime(run.completedAt ?? run.startedAt ?? run.createdAt)}
                        </TableCell>
                        <TableCell className="text-xs max-w-[220px] truncate text-muted-foreground" title={run.errorMessage ?? ""}>
                          {run.errorMessage ?? "Completed"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Webhook Activity & Recovery History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Bell className="h-4 w-4 text-primary" />
                <span>Webhook Status &amp; Events</span>
              </CardTitle>
              {webhookSummary && (
                <Badge variant={webhookSummary.configured ? "outline" : "secondary"} className="text-[10px]">
                  {webhookSummary.subscribedPagesCount}/{webhookSummary.connectedPagesCount} pages subscribed
                </Badge>
              )}
            </div>
            <CardDescription className="text-xs">
              Latest 15 incoming Meta leadgen webhook deliveries.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {activity.webhookEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No webhook events received yet.
              </p>
            ) : (
              <div className="rounded-md border border-border/80 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Lead ID</TableHead>
                      <TableHead className="text-xs">Received</TableHead>
                      <TableHead className="text-xs">Error</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activity.webhookEvents.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="text-xs">
                          <RunStatusBadge status={ev.status} />
                        </TableCell>
                        <TableCell className="text-[11px] font-mono text-muted-foreground">
                          {ev.externalLeadId ?? ev.eventId ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {formatMetaDateTime(ev.createdAt)}
                        </TableCell>
                        <TableCell className="text-xs max-w-[180px] truncate text-muted-foreground" title={ev.errorMessage ?? ""}>
                          {ev.errorMessage ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              <span>Recovery History</span>
            </CardTitle>
            <CardDescription className="text-xs">
              Latest 15 jobs that underwent automatic or manual retry recovery.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {activity.recoveryJobs.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No retried recovery jobs recorded yet.
              </p>
            ) : (
              <div className="rounded-md border border-border/80 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Job Type</TableHead>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Retries</TableHead>
                      <TableHead className="text-xs">Updated</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activity.recoveryJobs.map((job) => (
                      <TableRow key={job.id}>
                        <TableCell className="text-xs font-medium whitespace-nowrap">
                          {getMetaJobTypeLabel(job.jobType)}
                        </TableCell>
                        <TableCell className="text-xs">
                          <RunStatusBadge status={job.status} />
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">{job.retryCount}</TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {formatMetaDateTime(job.updatedAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
