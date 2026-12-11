"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  FolderKanban,
  Info,
  Layers,
  LayoutGrid,
  RefreshCw,
} from "lucide-react";
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import type { ConnectedMetaAssetsSummary } from "../repositories/meta-asset.repository";
import type { MetaAdvertisingHierarchyDto } from "../repositories/meta-sync.repository";
import type { MetaSyncStatusDto } from "../services/meta-sync.service";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import type { EligibleRepItem } from "./contextual-assignment-panel";
import {
  hasActiveMetaJobs,
  normalizeMetaWorkspaceTab,
  type MetaWorkspaceTab,
} from "../utils/meta-ui";
import { MetaHealthOverviewPanel } from "./meta-health-overview-panel";
import { MetaSyncReconcilePanel } from "./meta-sync-reconcile-panel";
import { MetaAssetsManager } from "./meta-assets-manager";
import { MetaAssetsReadOnlySummary } from "./meta-assets-readonly-summary";
import { MetaCampaignsTab } from "./meta-campaigns-tab";
import { MetaActivityTab } from "./meta-activity-tab";
import { MetaMockControlsPanel } from "./meta-mock-controls-panel";

const POLL_INTERVAL_MS = 4_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

interface MetaIntegrationWorkspaceProps {
  initialHealth: MetaIntegrationHealthSnapshot;
  initialConnectionStatus: "connected" | "disconnected" | "expired" | "error" | "missing";
  initialConnectedAssets: ConnectedMetaAssetsSummary;
  initialWebhookSummary: MetaWebhookSummaryData | null;
  initialHierarchy: MetaAdvertisingHierarchyDto;
  initialSyncStatus: MetaSyncStatusDto;
  reps: EligibleRepItem[];
  metaUserName: string | null;
  canManage: boolean;
  isMockMode?: boolean;
  isSuperAdmin?: boolean;
  isMockConnection?: boolean;
}

export function MetaIntegrationWorkspace({
  initialHealth,
  initialConnectionStatus,
  initialConnectedAssets,
  initialWebhookSummary,
  initialHierarchy,
  initialSyncStatus,
  reps,
  metaUserName,
  canManage,
  isMockMode = false,
  isSuperAdmin = false,
  isMockConnection = false,
}: MetaIntegrationWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeTab = normalizeMetaWorkspaceTab(searchParams.get("tab"));

  const handleTabChange = React.useCallback(
    (nextTabValue: string) => {
      const nextTab = normalizeMetaWorkspaceTab(nextTabValue);
      if (nextTab === activeTab) return;
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", nextTab);
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [activeTab, pathname, router, searchParams]
  );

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
              {(isMockMode || isMockConnection) && (
                <Badge
                  variant="outline"
                  className="text-[10px] border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                >
                  Mock Environment
                </Badge>
              )}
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

      {/* Dev-Only SuperAdmin Mock Environment Controls */}
      {isMockMode && isSuperAdmin && (
        <MetaMockControlsPanel onEnvironmentUpdated={handleActionTriggered} />
      )}

      {/* 4-Tab Workspace */}
      <Tabs
        value={activeTab}
        onValueChange={(value) => handleTabChange(String(value))}
        className="space-y-4"
      >
        <div className="border-b border-border/80 overflow-x-auto no-scrollbar">
          <TabsList variant="line" className="h-10 gap-2 sm:gap-4 px-0">
            <TabsTrigger value="overview" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>Overview</span>
            </TabsTrigger>
            <TabsTrigger value="assets" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <Layers className="h-3.5 w-3.5" />
              <span>Assets</span>
            </TabsTrigger>
            <TabsTrigger value="campaigns" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <FolderKanban className="h-3.5 w-3.5" />
              <span>Campaigns</span>
            </TabsTrigger>
            <TabsTrigger value="activity" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <Activity className="h-3.5 w-3.5" />
              <span>Activity</span>
              {health.jobs.recentFailedJobs.length > 0 && (
                <Badge variant="destructive" className="h-4 px-1.5 text-[10px] leading-none">
                  {health.jobs.recentFailedJobs.length}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="space-y-4 mt-0">
          <MetaHealthOverviewPanel
            health={health}
            canManage={canManage}
            metaUserName={metaUserName}
            businesses={initialConnectedAssets.businesses}
            webhookSummary={initialWebhookSummary}
            onSelectTab={(tab: MetaWorkspaceTab) => handleTabChange(tab)}
          />
          <MetaSyncReconcilePanel
            health={health}
            canManage={canManage}
            onActionTriggered={handleActionTriggered}
          />
        </TabsContent>

        <TabsContent value="assets" className="mt-0">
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
        </TabsContent>

        <TabsContent value="campaigns" className="mt-0">
          <MetaCampaignsTab
            initialHierarchy={initialHierarchy}
            initialSyncStatus={initialSyncStatus}
            reps={reps}
            canManage={canManage}
          />
        </TabsContent>

        <TabsContent value="activity" className="mt-0">
          <MetaActivityTab
            health={health}
            webhookSummary={initialWebhookSummary}
            canManage={canManage}
            onRetryTriggered={handleActionTriggered}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
