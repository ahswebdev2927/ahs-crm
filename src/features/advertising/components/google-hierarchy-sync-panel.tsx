"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  FolderTree,
  Layers,
  Megaphone,
  RefreshCw,
  Search,
  Sliders,
} from "lucide-react";
import type { GoogleAdvertisingHierarchyDto } from "../repositories/google-sync.repository";
import type { GoogleSyncStatusDto } from "../services/google-sync.service";
import type { SelectedAssignmentTarget } from "../types";

interface GoogleHierarchySyncPanelProps {
  hierarchy: GoogleAdvertisingHierarchyDto;
  syncStatus: GoogleSyncStatusDto;
  selectedTarget?: SelectedAssignmentTarget;
  onSelectTarget?: (target: SelectedAssignmentTarget) => void;
  onSyncCompleted: () => Promise<void>;
  canManage: boolean;
  manageAccountsHref?: string;
  campaignsHref?: string;
}

function formatSyncDate(value: Date | string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCampaignBudget(
  dailyBudgetPaise: number | null,
  amountMicros: number | null,
  currencyCode: string
): string | null {
  if (dailyBudgetPaise !== null) {
    const rupees = dailyBudgetPaise / 100;
    return `${new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: rupees % 1 === 0 ? 0 : 2,
    }).format(rupees)}/day`;
  }
  if (amountMicros !== null && amountMicros > 0) {
    const amount = amountMicros / 1_000_000;
    return `${currencyCode} ${amount.toLocaleString("en-IN", {
      maximumFractionDigits: 2,
    })}/day`;
  }
  return null;
}

function formatGoogleLabel(raw: string | null): string | null {
  if (!raw) return null;
  return raw
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function GoogleStatusBadge({ status }: { status: string }) {
  const normalized = status.toUpperCase();
  if (normalized === "ENABLED" || normalized === "ACTIVE" || normalized === "ELIGIBLE") {
    return (
      <Badge
        variant="outline"
        className="text-[10px] border-emerald-500/40 text-emerald-700 dark:text-emerald-400"
      >
        {normalized === "ENABLED" ? "Enabled" : normalized === "ELIGIBLE" ? "Eligible" : "Active"}
      </Badge>
    );
  }
  if (normalized === "PAUSED") {
    return (
      <Badge
        variant="outline"
        className="text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-400"
      >
        Paused
      </Badge>
    );
  }
  if (normalized === "ARCHIVED" || normalized === "REMOVED") {
    return (
      <Badge variant="outline" className="text-[10px] text-muted-foreground">
        {normalized === "REMOVED" ? "Removed" : "Archived"}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      {status}
    </Badge>
  );
}

export function GoogleHierarchySyncPanel({
  hierarchy,
  syncStatus,
  selectedTarget,
  onSelectTarget,
  onSyncCompleted,
  canManage,
  manageAccountsHref,
  campaignsHref,
}: GoogleHierarchySyncPanelProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all" | "active" | "archived">("all");
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [syncError, setSyncError] = React.useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = React.useState<string[]>([]);
  const [syncSuccess, setSyncSuccess] = React.useState<string | null>(null);

  const [expandedAccounts, setExpandedAccounts] = React.useState<Record<string, boolean>>(() =>
    hierarchy.accounts.length > 0 ? { [hierarchy.accounts[0].id]: true } : {}
  );
  const [expandedCampaigns, setExpandedCampaigns] = React.useState<Record<string, boolean>>({});
  const [expandedAdGroups, setExpandedAdGroups] = React.useState<Record<string, boolean>>({});

  const isConnected = syncStatus.connectionStatus === "connected";
  const latestJob = syncStatus.latestJob;
  const latestMeta = latestJob?.metadata as
    | { partialFailure?: boolean; summary?: Record<string, number> }
    | null
    | undefined;

  async function handleSync() {
    setIsSyncing(true);
    setSyncError(null);
    setSyncWarnings([]);
    setSyncSuccess(null);

    try {
      const response = await fetch("/api/integrations/google/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: {
          partialFailure?: boolean;
          warnings?: string[];
          summary?: {
            accountsProcessed?: number;
            campaignsUpserted?: number;
            adGroupsUpserted?: number;
            adsUpserted?: number;
            leadFormsUpserted?: number;
          };
        };
      } | null;

      if (!response.ok || !payload?.status) {
        setSyncError(
          payload?.message ??
            "Failed to synchronize Google Ads metadata. Verify your MCC connection and try again."
        );
        return;
      }

      const s = payload.data?.summary;
      setSyncSuccess(
        `Synced ${s?.campaignsUpserted ?? 0} campaigns, ${s?.adGroupsUpserted ?? 0} ad groups, ${s?.adsUpserted ?? 0} ads, and ${s?.leadFormsUpserted ?? 0} lead form assets across ${s?.accountsProcessed ?? 0} child account(s).`
      );
      if (payload.data?.warnings && payload.data.warnings.length > 0) {
        setSyncWarnings(payload.data.warnings);
      }

      await onSyncCompleted();
    } catch {
      setSyncError("Network error while synchronizing Google Ads metadata. Please try again.");
    } finally {
      setIsSyncing(false);
    }
  }

  const query = searchQuery.trim().toLowerCase();

  function matchesStatus(status: string): boolean {
    const upper = status.toUpperCase();
    if (statusFilter === "active") return upper !== "ARCHIVED" && upper !== "REMOVED";
    if (statusFilter === "archived") return upper === "ARCHIVED" || upper === "REMOVED";
    return true;
  }

  const toggleAccount = (id: string) =>
    setExpandedAccounts((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleCampaign = (id: string) =>
    setExpandedCampaigns((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleAdGroup = (id: string) =>
    setExpandedAdGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  const totalCampaigns = hierarchy.accounts.reduce((sum, a) => sum + a.campaigns.length, 0);
  const totalLeadForms = hierarchy.accounts.reduce((sum, a) => sum + a.leadForms.length, 0);

  return (
    <Card className="border-border/80 shadow-2xs">
      <CardHeader className="pb-3 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <FolderTree className="h-4 w-4 text-primary" />
              <span>Google Ads Hierarchy</span>
            </CardTitle>
            <CardDescription className="text-xs mt-0.5">
              Inspect synced child accounts, campaigns, ad groups, ads, and LEAD_FORM assets
              {onSelectTarget ? ", or configure campaign and ad lead routing rules." : "."}
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {manageAccountsHref && (
              <Link href={manageAccountsHref}>
                <Button variant="outline" size="sm" className="text-xs h-8 gap-1.5">
                  <span>Child Accounts</span>
                  <ExternalLink className="h-3 w-3" />
                </Button>
              </Link>
            )}
            {campaignsHref && (
              <Link href={campaignsHref}>
                <Button variant="outline" size="sm" className="text-xs h-8 gap-1.5">
                  <span>Assignment Rules</span>
                  <ExternalLink className="h-3 w-3" />
                </Button>
              </Link>
            )}
            {canManage && (
              <Button
                type="button"
                size="sm"
                className="text-xs h-8 gap-1.5"
                disabled={!isConnected || isSyncing}
                onClick={() => void handleSync()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                <span>{isSyncing ? "Syncing..." : "Sync Google Metadata"}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Last Sync Status Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Connection:</span>
            <Badge variant={isConnected ? "default" : "secondary"} className="text-[10px]">
              {syncStatus.connectionStatus === "missing"
                ? "Not connected"
                : syncStatus.connectionStatus}
            </Badge>
            <span className="text-muted-foreground ml-2">Last Sync:</span>
            <span className="font-medium">
              {formatSyncDate(latestJob?.completedAt ?? latestJob?.startedAt ?? null)}
            </span>
            {latestJob && (
              <Badge
                variant="outline"
                className={`text-[10px] ${
                  latestJob.status === "failed"
                    ? "border-destructive/50 text-destructive"
                    : latestMeta?.partialFailure
                      ? "border-amber-500/50 text-amber-700 dark:text-amber-400"
                      : "border-emerald-500/40 text-emerald-700 dark:text-emerald-400"
                }`}
              >
                {latestJob.status === "failed"
                  ? "Failed"
                  : latestMeta?.partialFailure
                    ? "Completed with warnings"
                    : latestJob.status}
              </Badge>
            )}
          </div>
          <div className="text-muted-foreground text-[11px] tabular-nums">
            {hierarchy.accounts.length} Child Account(s) · {totalCampaigns} Campaign(s) ·{" "}
            {totalLeadForms} Lead Form(s)
          </div>
        </div>

        {!isConnected && (
          <Alert>
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs flex flex-wrap items-center justify-between gap-2">
              <span>
                Google Ads is{" "}
                {syncStatus.connectionStatus === "expired"
                  ? "expired and needs reconnection"
                  : "not connected"}
                .
              </span>
              <Link href="/advertising/integrations" className="underline font-medium">
                Go to Integrations
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {syncError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">{syncError}</AlertDescription>
          </Alert>
        )}

        {syncSuccess && (
          <Alert className="border-emerald-500/40 bg-emerald-500/5">
            <AlertDescription className="text-xs text-emerald-800 dark:text-emerald-300">
              {syncSuccess}
            </AlertDescription>
          </Alert>
        )}

        {syncWarnings.length > 0 && (
          <Alert>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <AlertDescription className="text-xs space-y-1">
              <div className="font-medium">
                Partial sync warnings (existing records preserved):
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {syncWarnings.slice(0, 4).map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        {/* Filter Bar */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search child accounts, campaigns, ad groups, ads, or lead forms..."
              className="pl-8 h-8 text-xs"
              aria-label="Search Google advertising hierarchy"
            />
          </div>
          <div className="flex items-center gap-1 rounded-md border border-border/80 p-0.5 shrink-0">
            {(["all", "active", "archived"] as const).map((tab) => (
              <Button
                key={tab}
                type="button"
                size="sm"
                variant={statusFilter === tab ? "secondary" : "ghost"}
                className="h-7 px-2.5 text-xs capitalize"
                onClick={() => setStatusFilter(tab)}
              >
                {tab}
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {hierarchy.accounts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center space-y-2">
            <Megaphone className="h-6 w-6 text-muted-foreground mx-auto" />
            <p className="text-sm font-medium">No Google Ads hierarchy synced yet</p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Select one or more child accounts in{" "}
              <Link href="/advertising/integrations/google" className="underline text-foreground">
                Google Ads Child Accounts
              </Link>
              , then click <strong>Sync Google Metadata</strong> to retrieve campaigns, ad groups,
              ads, and lead form assets.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hierarchy.accounts.map((account) => {
              const filteredCampaigns = account.campaigns.filter((camp) => {
                if (!matchesStatus(camp.status)) return false;
                if (!query) return true;
                if (
                  camp.name.toLowerCase().includes(query) ||
                  camp.externalCampaignId.toLowerCase().includes(query) ||
                  account.name.toLowerCase().includes(query) ||
                  account.formattedAccountId.toLowerCase().includes(query) ||
                  camp.linkedLeadForms.some((f) => f.name.toLowerCase().includes(query))
                ) {
                  return true;
                }
                return camp.adGroups.some(
                  (ag) =>
                    ag.name.toLowerCase().includes(query) ||
                    ag.externalAdGroupId.toLowerCase().includes(query) ||
                    ag.ads.some(
                      (ad) =>
                        ad.name.toLowerCase().includes(query) ||
                        ad.externalAdId.toLowerCase().includes(query)
                    )
                );
              });

              const filteredForms = account.leadForms.filter(
                (form) =>
                  matchesStatus(form.status) &&
                  (!query ||
                    form.name.toLowerCase().includes(query) ||
                    form.externalFormId.toLowerCase().includes(query) ||
                    (form.headline ?? "").toLowerCase().includes(query) ||
                    account.name.toLowerCase().includes(query))
              );

              const isAccExpanded = Boolean(expandedAccounts[account.id] || query);

              return (
                <div
                  key={account.id}
                  className="rounded-lg border border-border/80 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleAccount(account.id)}
                    className="w-full flex items-center justify-between gap-2 bg-muted/40 px-3 py-2.5 text-left hover:bg-muted/60 transition-colors"
                    aria-expanded={isAccExpanded}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isAccExpanded ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                      )}
                      <Building2 className="h-4 w-4 text-primary shrink-0" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold truncate">{account.name}</span>
                          <span className="text-xs text-muted-foreground font-mono tabular-nums">
                            ({account.formattedAccountId})
                          </span>
                          {account.testAccount && (
                            <Badge variant="secondary" className="text-[10px]">
                              Test Account
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {account.currency} · {account.timezone} · {filteredCampaigns.length}{" "}
                          campaign(s) · {filteredForms.length} lead form(s)
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {account.accessibilityError && (
                        <Badge variant="destructive" className="text-[10px]">
                          Sync Warning
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-[10px]">
                        {account.status}
                      </Badge>
                    </div>
                  </button>

                  {isAccExpanded && (
                    <div className="divide-y divide-border/60">
                      {account.accessibilityError && (
                        <div className="px-4 py-2.5 bg-destructive/5 text-xs text-destructive flex items-center gap-2">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>{account.accessibilityError}</span>
                        </div>
                      )}

                      {filteredCampaigns.length === 0 ? (
                        <div className="px-4 py-4 text-xs text-muted-foreground">
                          No campaigns match the current filter in this child account.
                        </div>
                      ) : (
                        filteredCampaigns.map((camp) => {
                          const isCampExpanded = Boolean(expandedCampaigns[camp.id] || query);
                          const isCampSelected =
                            selectedTarget?.type === "campaign" && selectedTarget.id === camp.id;
                          const budgetText = formatCampaignBudget(
                            camp.dailyBudgetPaise,
                            camp.amountMicros,
                            camp.currencyCode
                          );
                          const channelLabel = formatGoogleLabel(camp.advertisingChannelType);

                          return (
                            <div key={camp.id} className="bg-background">
                              {/* Campaign Row */}
                              <div
                                className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2.5 pl-6 ${
                                  isCampSelected ? "bg-primary/5" : "hover:bg-muted/20"
                                }`}
                              >
                                <div className="flex items-start sm:items-center gap-2 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => toggleCampaign(camp.id)}
                                    className="mt-0.5 sm:mt-0 p-0.5 rounded hover:bg-muted"
                                    aria-label={`Toggle ad groups for ${camp.name}`}
                                    aria-expanded={isCampExpanded}
                                  >
                                    {isCampExpanded ? (
                                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                                    )}
                                  </button>
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-xs font-medium truncate">
                                        {camp.name}
                                      </span>
                                      <GoogleStatusBadge status={camp.status} />
                                      {channelLabel && (
                                        <Badge variant="secondary" className="text-[10px]">
                                          {channelLabel}
                                        </Badge>
                                      )}
                                      {budgetText && (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px] font-mono tabular-nums"
                                        >
                                          {budgetText}
                                        </Badge>
                                      )}
                                      {camp.linkedLeadForms.map((lf) => (
                                        <Badge
                                          key={lf.id}
                                          variant="outline"
                                          className="text-[10px] gap-1"
                                        >
                                          <FileText className="h-2.5 w-2.5" />
                                          <span>{lf.name}</span>
                                        </Badge>
                                      ))}
                                    </div>
                                    <div className="text-[11px] text-muted-foreground font-mono">
                                      ID: {camp.externalCampaignId} · {camp.adGroups.length} Ad
                                      Group(s)
                                    </div>
                                  </div>
                                </div>

                                {onSelectTarget && (
                                  <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
                                    <Badge
                                      variant={camp.hasCustomAssignment ? "default" : "outline"}
                                      className="text-[10px]"
                                    >
                                      {camp.hasCustomAssignment
                                        ? `Campaign: ${camp.customAssignmentMethod}`
                                        : "Global Default"}
                                    </Badge>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={isCampSelected ? "default" : "outline"}
                                      className="h-7 px-2.5 text-[11px] gap-1"
                                      onClick={() =>
                                        onSelectTarget({
                                          type: "campaign",
                                          id: camp.id,
                                          name: camp.name,
                                          accountName: account.name,
                                        })
                                      }
                                    >
                                      <Sliders className="h-3 w-3" />
                                      <span>Rules</span>
                                    </Button>
                                  </div>
                                )}
                              </div>

                              {/* Ad Groups */}
                              {isCampExpanded && (
                                <div className="pl-9 pr-3 pb-2 space-y-1.5">
                                  {camp.adGroups.filter((ag) => matchesStatus(ag.status)).length ===
                                  0 ? (
                                    <div className="text-[11px] text-muted-foreground py-1.5 pl-2">
                                      No ad groups synced for this campaign.
                                    </div>
                                  ) : (
                                    camp.adGroups
                                      .filter((ag) => matchesStatus(ag.status))
                                      .map((adGroup) => {
                                        const isGroupExpanded = Boolean(
                                          expandedAdGroups[adGroup.id] || query
                                        );
                                        const visibleAds = adGroup.ads.filter((a) =>
                                          matchesStatus(a.status)
                                        );
                                        const groupTypeLabel = formatGoogleLabel(adGroup.type);

                                        return (
                                          <div
                                            key={adGroup.id}
                                            className="rounded border border-border/60 bg-muted/15"
                                          >
                                            <button
                                              type="button"
                                              onClick={() => toggleAdGroup(adGroup.id)}
                                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-muted/30"
                                              aria-expanded={isGroupExpanded}
                                            >
                                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                {isGroupExpanded ? (
                                                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                ) : (
                                                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                )}
                                                <Layers className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                <span className="text-xs font-medium truncate">
                                                  {adGroup.name}
                                                </span>
                                                <GoogleStatusBadge status={adGroup.status} />
                                                {groupTypeLabel && (
                                                  <Badge variant="outline" className="text-[10px]">
                                                    {groupTypeLabel}
                                                  </Badge>
                                                )}
                                              </div>
                                              <span className="text-[11px] text-muted-foreground shrink-0 tabular-nums">
                                                {visibleAds.length} Ad(s) · ID:{" "}
                                                {adGroup.externalAdGroupId}
                                              </span>
                                            </button>

                                            {isGroupExpanded && (
                                              <div className="border-t border-border/50 divide-y divide-border/40">
                                                {visibleAds.length === 0 ? (
                                                  <div className="px-4 py-2 text-[11px] text-muted-foreground">
                                                    No ads in this ad group.
                                                  </div>
                                                ) : (
                                                  visibleAds.map((ad) => {
                                                    const isAdSelected =
                                                      selectedTarget?.type === "ad" &&
                                                      selectedTarget.id === ad.id;
                                                    const adTypeLabel = formatGoogleLabel(
                                                      ad.adType
                                                    );

                                                    return (
                                                      <div
                                                        key={ad.id}
                                                        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 pl-6 ${
                                                          isAdSelected ? "bg-primary/5" : ""
                                                        }`}
                                                      >
                                                        <div className="min-w-0">
                                                          <div className="flex flex-wrap items-center gap-1.5">
                                                            <span className="text-xs truncate">
                                                              {ad.name}
                                                            </span>
                                                            <GoogleStatusBadge status={ad.status} />
                                                            {adTypeLabel && (
                                                              <Badge
                                                                variant="secondary"
                                                                className="text-[10px]"
                                                              >
                                                                {adTypeLabel}
                                                              </Badge>
                                                            )}
                                                            {(ad.leadFormName ||
                                                              ad.externalFormId) && (
                                                              <Badge
                                                                variant="outline"
                                                                className="text-[10px] gap-1"
                                                              >
                                                                <FileText className="h-2.5 w-2.5" />
                                                                <span>
                                                                  {ad.leadFormName ??
                                                                    `Form ${ad.externalFormId}`}
                                                                </span>
                                                              </Badge>
                                                            )}
                                                          </div>
                                                          <div className="text-[11px] text-muted-foreground font-mono">
                                                            Ad ID: {ad.externalAdId}
                                                          </div>
                                                        </div>

                                                        {onSelectTarget && (
                                                          <div className="flex items-center gap-2 shrink-0">
                                                            <Badge
                                                              variant={
                                                                ad.hasCustomAssignment
                                                                  ? "default"
                                                                  : "outline"
                                                              }
                                                              className="text-[10px]"
                                                            >
                                                              {ad.hasCustomAssignment
                                                                ? `Ad Override: ${ad.customAssignmentMethod}`
                                                                : "Inherits Campaign"}
                                                            </Badge>
                                                            <Button
                                                              type="button"
                                                              size="sm"
                                                              variant={
                                                                isAdSelected ? "default" : "outline"
                                                              }
                                                              className="h-6 px-2 text-[11px]"
                                                              onClick={() =>
                                                                onSelectTarget({
                                                                  type: "ad",
                                                                  id: ad.id,
                                                                  name: ad.name,
                                                                  campaignId: camp.id,
                                                                  campaignName: camp.name,
                                                                  adSetName: adGroup.name,
                                                                })
                                                              }
                                                            >
                                                              Rules
                                                            </Button>
                                                          </div>
                                                        )}
                                                      </div>
                                                    );
                                                  })
                                                )}
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}

                      {/* Account Lead Form Assets */}
                      {filteredForms.length > 0 && (
                        <div className="p-3 bg-muted/15 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-medium flex items-center gap-1.5">
                              <FileText className="h-3.5 w-3.5 text-primary" />
                              <span>Lead Form Assets</span>
                            </div>
                            <Badge variant="outline" className="text-[10px]">
                              {filteredForms.length} Form(s)
                            </Badge>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {filteredForms.map((form) => (
                              <div
                                key={form.id}
                                className="flex items-start justify-between gap-2 rounded border border-border/60 bg-background px-2.5 py-2 text-xs"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="font-medium truncate">{form.name}</div>
                                  {form.headline && (
                                    <div className="text-[11px] text-muted-foreground truncate">
                                      {form.headline}
                                    </div>
                                  )}
                                  <div className="text-[11px] text-muted-foreground font-mono">
                                    Asset ID: {form.externalFormId} · {form.fieldCount} field(s)
                                    {form.customQuestionCount > 0
                                      ? ` · ${form.customQuestionCount} custom`
                                      : ""}
                                  </div>
                                  <div className="flex flex-wrap gap-1 pt-0.5">
                                    {form.isCustomerLevel && (
                                      <Badge variant="secondary" className="text-[10px]">
                                        Account-level
                                      </Badge>
                                    )}
                                    {form.linkedCampaignIds.length > 0 && (
                                      <Badge variant="outline" className="text-[10px]">
                                        {form.linkedCampaignIds.length} campaign link(s)
                                      </Badge>
                                    )}
                                    {form.hasWebhook && (
                                      <Badge variant="outline" className="text-[10px]">
                                        Webhook linked
                                      </Badge>
                                    )}
                                  </div>
                                </div>
                                <GoogleStatusBadge status={form.status} />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
