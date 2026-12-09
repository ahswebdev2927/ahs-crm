"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Activity,
  AlertTriangle,
  Bell,
  Clock,
  ExternalLink,
  Inbox,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import {
  formatMetaDateTime,
  formatTokenCountdown,
  type MetaHealthState,
} from "../utils/meta-ui";

interface MetaHealthOverviewPanelProps {
  health: MetaIntegrationHealthSnapshot;
  canManage: boolean;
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
}: MetaHealthOverviewPanelProps) {
  const conn = health.connection;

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

  return (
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

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Connection & Token Card */}
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Activity className="h-4 w-4 text-primary" />
                <span>Connection Health</span>
              </CardTitle>
              {getHealthBadge(conn.healthState)}
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Token Expiry:</span>
              <span className="font-medium flex items-center gap-1">
                <Clock className="h-3 w-3 text-muted-foreground" />
                {formatTokenCountdown(conn.tokenExpiresInSeconds)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Connected Pages:</span>
              <span className="font-medium">{conn.connectedPagesCount}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Ad Accounts:</span>
              <span className="font-medium">{conn.connectedAdAccountsCount}</span>
            </div>
          </CardContent>
        </Card>

        {/* Webhook Health Card */}
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Bell className="h-4 w-4 text-primary" />
              <span>Webhook Ingestion</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Total Events:</span>
              <span className="font-medium">{health.webhook.totalEvents}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Failed Events:</span>
              <span
                className={`font-medium ${
                  health.webhook.failedEvents > 0 ? "text-destructive" : ""
                }`}
              >
                {health.webhook.failedEvents}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Last Event:</span>
              <span className="font-medium text-right">
                {formatMetaDateTime(health.webhook.lastEventAt)}
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Lead Queue Health Card */}
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Inbox className="h-4 w-4 text-primary" />
                <span>Lead Queue Health</span>
              </CardTitle>
              {(health.leads.failedCount > 0 || health.leads.quarantinedCount > 0) && (
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Failed Leads:</span>
              <span
                className={`font-medium ${
                  health.leads.failedCount > 0 ? "text-destructive" : ""
                }`}
              >
                {health.leads.failedCount}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Quarantined:</span>
              <span className="font-medium">{health.leads.quarantinedCount}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Missing Metadata:</span>
              <span className="font-medium">{health.leads.missingMetadataCount}</span>
            </div>
            <div className="pt-1">
              <Link
                href="/advertising/incoming?platform=meta"
                className="text-[11px] text-primary hover:underline inline-flex items-center gap-1"
              >
                <span>Inspect incoming Meta leads</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
