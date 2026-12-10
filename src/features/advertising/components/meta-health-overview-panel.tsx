"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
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
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Building2,
  Clock,
  ExternalLink,
  Inbox,
  RefreshCw,
  ShieldAlert,
  Unlink,
} from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import {
  formatMetaDateTime,
  formatTokenCountdown,
  type MetaHealthState,
  type MetaWorkspaceTab,
} from "../utils/meta-ui";

interface MetaHealthOverviewPanelProps {
  health: MetaIntegrationHealthSnapshot;
  canManage: boolean;
  metaUserName?: string | null;
  businesses?: Array<{ id: string; name: string }>;
  webhookSummary?: MetaWebhookSummaryData | null;
  onSelectTab?: (tab: MetaWorkspaceTab) => void;
}

function getHealthBadge(state: MetaHealthState) {
  switch (state) {
    case "healthy":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-xs">
          Healthy
        </Badge>
      );
    case "rate_limited":
      return (
        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-xs">
          Rate Limited
        </Badge>
      );
    case "expired":
      return (
        <Badge variant="destructive" className="text-xs">
          Token Expired
        </Badge>
      );
    case "permission_required":
      return (
        <Badge variant="destructive" className="text-xs">
          Permission Required
        </Badge>
      );
    case "error":
      return (
        <Badge variant="destructive" className="text-xs">
          Connection Error
        </Badge>
      );
    default:
      return (
        <Badge variant="secondary" className="text-xs">
          Disconnected
        </Badge>
      );
  }
}

export function MetaHealthOverviewPanel({
  health,
  canManage,
  metaUserName,
  businesses = [],
  webhookSummary = null,
  onSelectTab,
}: MetaHealthOverviewPanelProps) {
  const router = useRouter();
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [isDisconnecting, setIsDisconnecting] = React.useState(false);
  const [disconnectError, setDisconnectError] = React.useState<string | null>(null);
  const conn = health.connection;

  async function handleDisconnect() {
    setIsDisconnecting(true);
    setDisconnectError(null);
    try {
      const response = await fetch("/api/integrations/meta/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!response.ok || !data?.status) {
        setDisconnectError(data?.message ?? "Failed to disconnect Meta integration.");
        return;
      }

      setDisconnectOpen(false);
      router.refresh();
    } catch {
      setDisconnectError("Network error while disconnecting Meta integration.");
    } finally {
      setIsDisconnecting(false);
    }
  }

  if (!conn) {
    return (
      <Card className="border-border/80 shadow-2xs">
        <CardHeader>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            <span>Connection Health</span>
          </CardTitle>
          <CardDescription className="text-xs">
            No Meta Business connection is configured for AHS yet.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canManage ? (
            <a href="/api/integrations/meta/connect">
              <Button size="sm" className="text-xs gap-1.5">
                <span>Connect Meta Business</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
          ) : (
            <p className="text-xs text-muted-foreground">
              Ask a SuperAdmin with <code className="font-mono">advertising:manage</code> permission to connect Meta Lead Ads.
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  const businessLabel =
    businesses.length > 0
      ? businesses.map((b) => b.name).join(", ")
      : "Direct / Unassigned";

  const lastSuccessAt =
    health.sync.lastReconciliationStatus === "completed" &&
    health.sync.lastMetadataSyncStatus === "completed"
      ? (health.sync.lastReconciliationAt ?? health.sync.lastMetadataSyncAt)
      : health.sync.lastMetadataSyncStatus === "completed"
        ? health.sync.lastMetadataSyncAt
        : health.sync.lastReconciliationStatus === "completed"
          ? health.sync.lastReconciliationAt
          : (health.sync.lastMetadataSyncAt ?? health.sync.lastReconciliationAt);

  const failedJobsCount = health.jobs.recentFailedJobs.length;

  return (
    <>
      <div className="space-y-4">
        {(conn.requiresReauthorization || conn.errorMessage) && (
          <Alert variant="destructive" className="py-3">
            <ShieldAlert className="h-4 w-4" />
            <AlertDescription className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <span>
                {conn.errorMessage ??
                  "Meta authorization needs to be renewed before leads and metadata can sync."}
              </span>
              {canManage && conn.requiresReauthorization && (
                <a href="/api/integrations/meta/connect" className="shrink-0">
                  <Button size="sm" variant="outline" className="h-7 text-xs gap-1.5 bg-background">
                    <RefreshCw className="h-3 w-3" />
                    <span>Reconnect Meta</span>
                  </Button>
                </a>
              )}
            </AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Business & Authorization Card */}
          <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-primary" />
                  <span>Business &amp; Authorization</span>
                </CardTitle>
                {getHealthBadge(conn.healthState)}
              </div>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Connected Business</span>
                  <span className="font-medium text-right truncate max-w-[180px]" title={businessLabel}>
                    {businessLabel}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Authorized User</span>
                  <span className="font-medium text-right">{metaUserName ?? "—"}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Authorization</span>
                  <span className="font-medium capitalize">{conn.status}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Token Expiry</span>
                  <span className="font-medium flex items-center gap-1">
                    <Clock className="h-3 w-3 text-muted-foreground" />
                    {formatTokenCountdown(conn.tokenExpiresInSeconds)}
                  </span>
                </div>
              </div>

              {canManage && (
                <div className="flex items-center gap-2 pt-1 border-t border-border/60">
                  <a href="/api/integrations/meta/connect" className="flex-1">
                    <Button type="button" variant="outline" size="sm" className="w-full h-7 text-xs gap-1.5">
                      <RefreshCw className="h-3 w-3" />
                      <span>Reconnect</span>
                    </Button>
                  </a>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => {
                      setDisconnectError(null);
                      setDisconnectOpen(true);
                    }}
                  >
                    <Unlink className="h-3 w-3" />
                    <span>Disconnect</span>
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Connected Assets & Webhook Status Card */}
          <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Bell className="h-4 w-4 text-primary" />
                  <span>Assets &amp; Webhooks</span>
                </CardTitle>
                {webhookSummary && (
                  <Badge
                    variant={webhookSummary.configured ? "outline" : "secondary"}
                    className="text-[10px]"
                  >
                    {webhookSummary.configured ? "Webhooks Ready" : "Setup Incomplete"}
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Connected Pages</span>
                  <span className="font-medium tabular-nums">{conn.connectedPagesCount}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Selected Ad Accounts</span>
                  <span className="font-medium tabular-nums">{conn.connectedAdAccountsCount}</span>
                </div>
                {webhookSummary && (
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Page Subscriptions</span>
                    <span className="font-medium tabular-nums">
                      {webhookSummary.subscribedPagesCount} / {webhookSummary.connectedPagesCount}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Last Webhook Event</span>
                  <span className="font-medium text-right">
                    {formatMetaDateTime(health.webhook.lastEventAt)}
                  </span>
                </div>
              </div>

              {onSelectTab && (
                <div className="pt-1 border-t border-border/60">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-0 text-xs text-primary hover:bg-transparent hover:underline gap-1"
                    onClick={() => onSelectTab("assets")}
                  >
                    <span>Manage connected assets</span>
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Sync & Failures Summary Card */}
          <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Activity className="h-4 w-4 text-primary" />
                  <span>Sync &amp; Queue Summary</span>
                </CardTitle>
                {(failedJobsCount > 0 || health.leads.failedCount > 0 || health.leads.quarantinedCount > 0) && (
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Last Successful Sync</span>
                  <span className="font-medium text-right">
                    {formatMetaDateTime(lastSuccessAt)}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Failed Jobs</span>
                  <span className={`font-medium tabular-nums ${failedJobsCount > 0 ? "text-destructive" : ""}`}>
                    {failedJobsCount}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Failed / Quarantined Leads</span>
                  <span className="font-medium tabular-nums">
                    {health.leads.failedCount} / {health.leads.quarantinedCount}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Webhook Failures</span>
                  <span className={`font-medium tabular-nums ${health.webhook.failedEvents > 0 ? "text-destructive" : ""}`}>
                    {health.webhook.failedEvents}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
                {onSelectTab && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-0 text-xs text-primary hover:bg-transparent hover:underline gap-1"
                    onClick={() => onSelectTab("activity")}
                  >
                    <span>View activity</span>
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                )}
                <Link
                  href="/advertising/incoming?platform=meta"
                  className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                >
                  <Inbox className="h-3 w-3" />
                  <span>Incoming leads</span>
                </Link>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect Meta Lead Ads?</DialogTitle>
            <DialogDescription>
              This clears stored Meta access credentials from AHS CRM. Existing lead history and audit records are preserved, and you can reconnect at any time.
            </DialogDescription>
          </DialogHeader>

          {disconnectError && (
            <Alert variant="destructive" className="py-2">
              <AlertDescription className="text-xs">{disconnectError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDisconnectOpen(false)}
              disabled={isDisconnecting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleDisconnect}
              disabled={isDisconnecting}
            >
              {isDisconnecting ? "Disconnecting..." : "Disconnect Meta"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
