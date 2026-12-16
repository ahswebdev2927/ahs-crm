"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FolderKanban,
  Layers,
} from "lucide-react";
import { getGoogleAdvertisingHierarchyAction } from "../actions/advertising.actions";
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import type { ConnectedGoogleAccountsSummary } from "../repositories/google-account.repository";
import type { GoogleAdvertisingHierarchyDto } from "../repositories/google-sync.repository";
import type { GoogleSyncStatusDto } from "../services/google-sync.service";
import type { GoogleWebhookStatusDto } from "../services/google-webhook.service";
import { GoogleChildAccountsManager } from "./google-child-accounts-manager";
import { GoogleChildAccountsReadOnlySummary } from "./google-child-accounts-readonly-summary";
import { GoogleHierarchySyncPanel } from "./google-hierarchy-sync-panel";
import { GoogleWebhookStatusCard } from "./google-webhook-status-card";

type GoogleWorkspaceTab = "accounts" | "campaigns";

function normalizeGoogleWorkspaceTab(raw: string | null): GoogleWorkspaceTab {
  return raw === "campaigns" ? "campaigns" : "accounts";
}

interface GoogleAccountsWorkspaceProps {
  health: GoogleConnectionHealthSnapshot;
  connectedSummary: ConnectedGoogleAccountsSummary;
  initialHierarchy: GoogleAdvertisingHierarchyDto;
  initialSyncStatus: GoogleSyncStatusDto;
  initialWebhookStatus: GoogleWebhookStatusDto;
  canManage: boolean;
}

export function GoogleAccountsWorkspace({
  health,
  connectedSummary,
  initialHierarchy,
  initialSyncStatus,
  initialWebhookStatus,
  canManage,
}: GoogleAccountsWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeTab = normalizeGoogleWorkspaceTab(searchParams.get("tab"));

  const [hierarchy, setHierarchy] = React.useState(initialHierarchy);
  const [syncStatus, setSyncStatus] = React.useState(initialSyncStatus);

  const isConnected = health.status === "connected";
  const needsReconnect = health.status === "expired" || health.status === "error";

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

  const refreshHierarchy = React.useCallback(async () => {
    const next = await getGoogleAdvertisingHierarchyAction();
    setHierarchy(next.hierarchy);
    setSyncStatus(next.syncStatus);
    router.refresh();
  }, [router]);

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
                Google Ads MCC &amp; Child Accounts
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
            </div>
            <p className="text-xs text-muted-foreground">
              Manage AHS Google Ads Manager Account (MCC), selected child accounts, and synchronized campaign metadata.
            </p>
          </div>
        </div>

        {canManage && needsReconnect && (
          <a href="/api/integrations/google/connect" className="shrink-0">
            <Button size="sm" className="text-xs gap-1.5">
              <span>Reconnect Google</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
        )}
      </div>

      {health.errorMessage && needsReconnect && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs">{health.errorMessage}</AlertDescription>
        </Alert>
      )}

      <Tabs
        value={activeTab}
        onValueChange={(value) => handleTabChange(String(value))}
        className="space-y-4"
      >
        <div className="border-b border-border/80 overflow-x-auto no-scrollbar">
          <TabsList variant="line" className="h-10 gap-2 sm:gap-4 px-0">
            <TabsTrigger value="accounts" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <Layers className="h-3.5 w-3.5" />
              <span>MCC &amp; Child Accounts</span>
            </TabsTrigger>
            <TabsTrigger value="campaigns" className="text-xs sm:text-sm gap-1.5 px-2.5 py-2">
              <FolderKanban className="h-3.5 w-3.5" />
              <span>Campaigns &amp; Hierarchy</span>
            </TabsTrigger>
          </TabsList>
        </div>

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
      </Tabs>
    </div>
  );
}
