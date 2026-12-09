"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ArrowLeft, ExternalLink, Info, RefreshCw, AlertTriangle } from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import type { ConnectedMetaAssetsSummary } from "../repositories/meta-asset.repository";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import { hasActiveMetaJobs } from "../utils/meta-ui";
import { MetaHealthOverviewPanel } from "./meta-health-overview-panel";
import { MetaSyncReconcilePanel } from "./meta-sync-reconcile-panel";
import { MetaFailedJobsPanel } from "./meta-failed-jobs-panel";
import { MetaAssetsManager } from "./meta-assets-manager";
import { MetaAssetsReadOnlySummary } from "./meta-assets-readonly-summary";

const POLL_INTERVAL_MS = 4_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

interface MetaIntegrationWorkspaceProps {
  initialHealth: MetaIntegrationHealthSnapshot;
  initialConnectionStatus: "connected" | "disconnected" | "expired" | "error" | "missing";
  initialConnectedAssets: ConnectedMetaAssetsSummary;
  initialWebhookSummary: MetaWebhookSummaryData | null;
  metaUserName: string | null;
  canManage: boolean;
}

export function MetaIntegrationWorkspace({
  initialHealth,
  initialConnectionStatus,
  initialConnectedAssets,
  initialWebhookSummary,
  metaUserName,
  canManage,
}: MetaIntegrationWorkspaceProps) {
  const [health, setHealth] = React.useState<MetaIntegrationHealthSnapshot>(initialHealth);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [pollError, setPollError] = React.useState<string | null>(null);
  const [pollPaused, setPollPaused] = React.useState(false);
  const [actionWatchActive, setActionWatchActive] = React.useState(false);

  const inFlightRef = React.useRef(false);
  const consecutiveErrorsRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchHealth = React.useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setIsRefreshing(true);

    try {
      const response = await fetch("/api/integrations/meta/health?ownershipType=ahs", {
        method: "GET",
        cache: "no-store",
        signal,
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: MetaIntegrationHealthSnapshot;
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        consecutiveErrorsRef.current += 1;
        if (mountedRef.current) {
          setPollError(payload?.message ?? "Unable to refresh Meta integration health.");
          if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
            setPollPaused(true);
            setActionWatchActive(false);
          }
        }
        return false;
      }

      consecutiveErrorsRef.current = 0;
      if (mountedRef.current) {
        setHealth(payload.data);
        setPollError(null);
        setPollPaused(false);
        if (!hasActiveMetaJobs(payload.data.jobs.countsByType)) {
          setActionWatchActive(false);
        }
      }
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return false;
      }
      consecutiveErrorsRef.current += 1;
      if (mountedRef.current) {
        setPollError("Network error while checking Meta integration health.");
        if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
          setPollPaused(true);
          setActionWatchActive(false);
        }
      }
      return false;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, []);

  const activeJobsPresent = hasActiveMetaJobs(health.jobs.countsByType);
  const shouldPoll = !pollPaused && (activeJobsPresent || actionWatchActive);

  React.useEffect(() => {
    if (!shouldPoll) return;

    const controller = new AbortController();
    const backoffMultiplier = Math.min(4, 2 ** consecutiveErrorsRef.current);
    const delayMs = POLL_INTERVAL_MS * backoffMultiplier;

    const timer = window.setTimeout(() => {
      void fetchHealth(controller.signal);
    }, delayMs);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [shouldPoll, health, fetchHealth]);

  const handleActionTriggered = React.useCallback(async () => {
    consecutiveErrorsRef.current = 0;
    setPollPaused(false);
    setActionWatchActive(true);
    await fetchHealth();
  }, [fetchHealth]);

  const handleManualRefresh = React.useCallback(async () => {
    consecutiveErrorsRef.current = 0;
    setPollPaused(false);
    await fetchHealth();
  }, [fetchHealth]);

  return (
    <div className="space-y-6">
      {/* Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/advertising/integrations">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Integrations</span>
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight">
                Meta Integration Management
              </h1>
              {shouldPoll && (
                <Badge
                  variant="outline"
                  className="text-[10px] border-blue-500/40 text-blue-600 dark:text-blue-400"
                >
                  Live Updating
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Monitor connection health, sync &amp; reconciliation status, failed job recovery, and connected Meta assets.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link href="/advertising/campaigns">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <span>Campaigns &amp; Rules</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5"
            disabled={isRefreshing}
            onClick={() => void handleManualRefresh()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>{isRefreshing ? "Refreshing..." : "Refresh Health"}</span>
          </Button>
        </div>
      </div>

      {/* Read-Only Banner for Sales Managers */}
      {!canManage && (
        <Alert className="border-border/80 bg-muted/30 py-2.5">
          <Info className="h-4 w-4 text-primary" />
          <AlertDescription className="text-xs">
            You are viewing Meta integration health and connected assets in read-only mode (
            <code className="font-mono">advertising:view</code>). Configuration, sync, and job recovery actions require{" "}
            <code className="font-mono">advertising:manage</code>.
          </AlertDescription>
        </Alert>
      )}

      {/* Poll Error Banner */}
      {pollError && (
        <Alert variant="destructive" className="py-2.5">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <span>
              {pollError}
              {pollPaused ? " Automatic polling paused after repeated failures." : ""}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs bg-background shrink-0"
              onClick={() => void handleManualRefresh()}
            >
              Retry Status Check
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* 1. Connection Health Overview */}
      <MetaHealthOverviewPanel health={health} canManage={canManage} />

      {/* 2. Sync & Lead Reconciliation Controls */}
      <MetaSyncReconcilePanel
        health={health}
        canManage={canManage}
        onActionTriggered={handleActionTriggered}
      />

      {/* 3. Background Jobs & Failed Job Recovery */}
      <MetaFailedJobsPanel
        health={health}
        canManage={canManage}
        onRetryTriggered={handleActionTriggered}
      />

      {/* 4. Assets & Webhooks (Editable for Manage, Read-Only for View) */}
      {canManage ? (
        <MetaAssetsManager
          initialConnectionStatus={initialConnectionStatus}
          canManage={canManage}
          embedded
        />
      ) : (
        <MetaAssetsReadOnlySummary
          connectedAssets={initialConnectedAssets}
          webhookSummary={initialWebhookSummary}
          metaUserName={metaUserName}
        />
      )}
    </div>
  );
}
