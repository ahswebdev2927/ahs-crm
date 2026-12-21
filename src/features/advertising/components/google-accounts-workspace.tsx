"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FolderKanban,
  Layers,
  LayoutGrid,
  RefreshCw,
} from "lucide-react";
import { getGoogleAdvertisingHierarchyAction } from "../actions/advertising.actions";
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import type { ConnectedGoogleAccountsSummary } from "../repositories/google-account.repository";
import type { GoogleAdvertisingHierarchyDto } from "../repositories/google-sync.repository";
import type { GoogleSyncStatusDto } from "../services/google-sync.service";
import type { GoogleWebhookStatusDto } from "../services/google-webhook.service";
import {
  hasActiveGoogleJobs,
  normalizeGoogleWorkspaceTab,
  type GoogleWorkspaceTab,
} from "../utils/google-ui";
import { GoogleChildAccountsManager } from "./google-child-accounts-manager";
import { GoogleChildAccountsReadOnlySummary } from "./google-child-accounts-readonly-summary";
import { GoogleHierarchySyncPanel } from "./google-hierarchy-sync-panel";
import { GoogleWebhookStatusCard } from "./google-webhook-status-card";
import { GoogleHealthOverviewPanel } from "./google-health-overview-panel";
import { GoogleSyncReconcilePanel } from "./google-sync-reconcile-panel";
import { GoogleActivityTab } from "./google-activity-tab";
import { GoogleMockControlsPanel } from "./google-mock-controls-panel";

const POLL_INTERVAL_MS = 4_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

interface GoogleAccountsWorkspaceProps {
  health: GoogleConnectionHealthSnapshot;
  connectedSummary: ConnectedGoogleAccountsSummary;
  initialHierarchy: GoogleAdvertisingHierarchyDto;
  initialSyncStatus: GoogleSyncStatusDto;
  initialWebhookStatus: GoogleWebhookStatusDto;
  canManage: boolean;
  isMockMode?: boolean;
  isSuperAdmin?: boolean;
}

export function GoogleAccountsWorkspace({
  health: initialHealth,
  connectedSummary,
  initialHierarchy,
  initialSyncStatus,
  initialWebhookStatus,
  canManage,
  isMockMode = false,
  isSuperAdmin = false,
}: GoogleAccountsWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeTab = normalizeGoogleWorkspaceTab(searchParams.get("tab"));

  const [health, setHealth] = React.useState<GoogleConnectionHealthSnapshot>(initialHealth);
  const [hierarchy, setHierarchy] = React.useState(initialHierarchy);
  const [syncStatus, setSyncStatus] = React.useState(initialSyncStatus);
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

  const handleTabChange = React.useCallback(
    (nextValue: string) => {
      const nextTab = normalizeGoogleWorkspaceTab(nextValue);
      if (nextTab === activeTab) return;
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", nextTab);
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [activeTab, pathname, router, searchParams]
  );

  const selectTab = React.useCallback(
    (tab: GoogleWorkspaceTab) => {
      handleTabChange(tab);
    },
    [handleTabChange]
  );

  const fetchHealth = React.useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setIsRefreshing(true);

    try {
      const response = await fetch("/api/integrations/google/health?ownershipType=ahs", {
        method: "GET",
        cache: "no-store",
        signal,
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: GoogleConnectionHealthSnapshot;
      } | null;

      if (!mountedRef.current) return false;

      if (!response.ok || !payload?.status || !payload.data) {
        consecutiveErrorsRef.current += 1;
        setPollError(payload?.message ?? "Unable to refresh Google integration health.");
        if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
          setPollPaused(true);
        }
        return false;
      }

      consecutiveErrorsRef.current = 0;
      setPollError(null);
      setPollPaused(false);
      setHealth(payload.data);
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return false;
      }
      if (!mountedRef.current) return false;
      consecutiveErrorsRef.current += 1;
      setPollError("Network error while refreshing Google integration health.");
      if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
        setPollPaused(true);
      }
      return false;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, []);

  const refreshHierarchy = React.useCallback(async () => {
    const next = await getGoogleAdvertisingHierarchyAction();
    setHierarchy(next.hierarchy);
    setSyncStatus(next.syncStatus);
    await fetchHealth();
    router.refresh();
  }, [fetchHealth, router]);

  const handleActionTriggered = React.useCallback(async () => {
    setActionWatchActive(true);
    setPollPaused(false);
    consecutiveErrorsRef.current = 0;
    await fetchHealth();
    router.refresh();
  }, [fetchHealth, router]);

  const activeJobsPresent = hasActiveGoogleJobs(health);

  React.useEffect(() => {
    if (!activeJobsPresent && actionWatchActive) {
      const timer = setTimeout(() => {
        if (mountedRef.current) {
          setActionWatchActive(false);
        }
      }, POLL_INTERVAL_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [actionWatchActive, activeJobsPresent]);

  const shouldPoll = !pollPaused && (activeJobsPresent || actionWatchActive);

  React.useEffect(() => {
    if (!shouldPoll) return undefined;

    const controller = new AbortController();
    const interval = setInterval(() => {
      void fetchHealth(controller.signal);
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [fetchHealth, shouldPoll]);

  const isConnected = health.status === "connected";
  const needsReconnect =
    health.status === "expired" ||
    health.status === "error" ||
    health.requiresReauthorization;
  const failedBadgeCount = health.jobs.failed + health.jobs.retrying;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/advertising/integrations">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Integrations</span>
            </Button>
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight">
                Google Ads Integration
              </h1>
              {isConnected ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Connected</span>
                </Badge>
              ) : needsReconnect ? (
                <Badge variant="destructive" className="text-[10px] gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  <span>{health.status === "expired" ? "Expired" : "Error"}</span>
                </Badge>
              ) : (
                <Badge variant="secondary" className="text-[10px]">
                  Disconnected
                </Badge>
              )}
              {shouldPoll && (
                <Badge variant="outline" className="text-[10px] gap-1">
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  <span>Live syncing</span>
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Manage AHS Google Ads Manager Account (MCC), selected child accounts, campaign hierarchy, and recovery queues.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5"
            disabled={isRefreshing}
            onClick={() => {
              setPollPaused(false);
              consecutiveErrorsRef.current = 0;
              void fetchHealth();
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>{isRefreshing ? "Refreshing..." : "Refresh Status"}</span>
          </Button>

          {canManage && needsReconnect && (
            <a href="/api/integrations/google/connect">
              <Button size="sm" className="text-xs gap-1.5">
                <span>Reconnect Google</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
          )}
        </div>
      </div>

      {pollError && (
        <Alert variant={pollPaused ? "destructive" : "default"}>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs flex flex-wrap items-center justify-between gap-2">
            <span>
              {pollError}
              {pollPaused ? " Live polling paused after repeated errors." : ""}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                setPollPaused(false);
                consecutiveErrorsRef.current = 0;
                void fetchHealth();
              }}
            >
              Retry Now
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {isMockMode && isSuperAdmin && (
        <GoogleMockControlsPanel onEnvironmentUpdated={handleActionTriggered} />
      )}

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
            <TabsTrigger value="accounts" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <Layers className="h-3.5 w-3.5" />
              <span>MCC &amp; Child Accounts</span>
            </TabsTrigger>
            <TabsTrigger value="campaigns" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <FolderKanban className="h-3.5 w-3.5" />
              <span>Campaigns &amp; Lead Forms</span>
            </TabsTrigger>
            <TabsTrigger value="activity" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <Activity className="h-3.5 w-3.5" />
              <span>Activity &amp; Recovery</span>
              {failedBadgeCount > 0 && (
                <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-4">
                  {failedBadgeCount}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="mt-0 space-y-6">
          <GoogleHealthOverviewPanel
            health={health}
            webhookStatus={initialWebhookStatus}
            canManage={canManage}
            onActionTriggered={handleActionTriggered}
            onSelectTab={selectTab}
          />
          <GoogleSyncReconcilePanel
            health={health}
            canManage={canManage}
            onActionTriggered={handleActionTriggered}
          />
        </TabsContent>

        <TabsContent value="accounts" className="mt-0 space-y-6">
          <GoogleWebhookStatusCard initialStatus={initialWebhookStatus} />
          {canManage ? (
            <GoogleChildAccountsManager
              initialConnectionStatus={health.status}
              canManage={canManage}
            />
          ) : (
            <GoogleChildAccountsReadOnlySummary
              summary={connectedSummary}
              googleUserEmail={health.googleUserEmail}
            />
          )}
        </TabsContent>

        <TabsContent value="campaigns" className="mt-0">
          <GoogleHierarchySyncPanel
            hierarchy={hierarchy}
            syncStatus={syncStatus}
            onSyncCompleted={refreshHierarchy}
            canManage={canManage}
            campaignsHref="/advertising/campaigns?platform=google"
          />
        </TabsContent>

        <TabsContent value="activity" className="mt-0">
          <GoogleActivityTab
            health={health}
            webhookStatus={initialWebhookStatus}
            canManage={canManage}
            onRetryTriggered={handleActionTriggered}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
