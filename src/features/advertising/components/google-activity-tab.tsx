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
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import type { GoogleWebhookStatusDto } from "../services/google-webhook.service";
import { formatGoogleDateTime, getGoogleJobTypeLabel } from "../utils/google-ui";
import { GoogleFailedJobsPanel } from "./google-failed-jobs-panel";

interface GoogleActivityTabProps {
  health: GoogleConnectionHealthSnapshot;
  webhookStatus: GoogleWebhookStatusDto;
  canManage: boolean;
  onRetryTriggered: () => Promise<void>;
}

function RunStatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  if (normalized === "completed" || normalized === "processed" || normalized === "queued") {
    return (
      <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
        {status}
      </Badge>
    );
  }
  if (normalized === "failed" || normalized === "error") {
    return (
      <Badge variant="destructive" className="text-[10px]">
        {status}
      </Badge>
    );
  }
  if (normalized === "running" || normalized === "pending" || normalized === "retrying") {
    return (
      <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30 text-[10px]">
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

export function GoogleActivityTab({
  health,
  webhookStatus,
  canManage,
  onRetryTriggered,
}: GoogleActivityTabProps) {
  const activity = health.activity ?? {
    metadataSyncRuns: [],
    reconciliationRuns: [],
    webhookEvents: [],
  };
  const recentLogs = health.recentLogs ?? [];

  return (
    <div className="space-y-4">
      <GoogleFailedJobsPanel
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
              Latest 15 campaign, ad group, ad, and lead form synchronization runs.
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
                          {formatGoogleDateTime(
                            run.completedAt ?? run.startedAt ?? run.createdAt
                          )}
                        </TableCell>
                        <TableCell
                          className="text-xs max-w-[220px] truncate text-muted-foreground"
                          title={run.errorMessage ?? ""}
                        >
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
                          {formatGoogleDateTime(
                            run.completedAt ?? run.startedAt ?? run.createdAt
                          )}
                        </TableCell>
                        <TableCell
                          className="text-xs max-w-[220px] truncate text-muted-foreground"
                          title={run.errorMessage ?? ""}
                        >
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

      {/* Webhook Events & Structured Sync Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Bell className="h-4 w-4 text-primary" />
                <span>Webhook Deliveries</span>
              </CardTitle>
              <Badge
                variant={webhookStatus.configured ? "outline" : "secondary"}
                className="text-[10px]"
              >
                {webhookStatus.configured ? "Secret configured" : "Secret missing"}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              Latest 15 incoming Google Ads Lead Form webhook deliveries.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {activity.webhookEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No Google webhook events received yet.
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
                          {formatGoogleDateTime(ev.createdAt)}
                        </TableCell>
                        <TableCell
                          className="text-xs max-w-[180px] truncate text-muted-foreground"
                          title={ev.errorMessage ?? ""}
                        >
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
              <span>Sync &amp; Recovery Logs</span>
            </CardTitle>
            <CardDescription className="text-xs">
              Latest 20 structured audit logs across Google sync, retrieval, and recovery jobs.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {recentLogs.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No Google sync logs recorded yet.
              </p>
            ) : (
              <div className="rounded-md border border-border/80 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Job Type</TableHead>
                      <TableHead className="text-xs">Level</TableHead>
                      <TableHead className="text-xs">Message</TableHead>
                      <TableHead className="text-xs">Time</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recentLogs.map((log) => (
                      <TableRow key={log.id}>
                        <TableCell className="text-xs font-medium whitespace-nowrap">
                          {getGoogleJobTypeLabel(log.jobType)}
                        </TableCell>
                        <TableCell className="text-xs">
                          <RunStatusBadge status={log.level} />
                        </TableCell>
                        <TableCell
                          className="text-xs max-w-[220px] truncate text-muted-foreground"
                          title={log.message}
                        >
                          {log.message}
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {formatGoogleDateTime(log.createdAt)}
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
