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
import type { MetaAdvertisingHierarchyDto } from "../repositories/meta-sync.repository";
import type { MetaSyncStatusDto } from "../services/meta-sync.service";

export type SelectedAssignmentTarget =
  | { type: "global" }
  | { type: "campaign"; id: string; name: string; accountName: string }
  | {
      type: "ad";
      id: string;
      name: string;
      campaignId: string;
      campaignName: string;
      adSetName: string;
    };

interface MetaHierarchySyncPanelProps {
  hierarchy: MetaAdvertisingHierarchyDto;
  syncStatus: MetaSyncStatusDto;
  selectedTarget: SelectedAssignmentTarget;
  onSelectTarget: (target: SelectedAssignmentTarget) => void;
  onSyncCompleted: () => Promise<void>;
  canManage: boolean;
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

function StatusBadge({ status }: { status: string }) {
  const normalized = status.toUpperCase();
  if (normalized === "ACTIVE") {
    return (
      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-700 dark:text-emerald-400">
        Active
      </Badge>
    );
  }
  if (normalized === "PAUSED") {
    return (
      <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-400">
        Paused
      </Badge>
    );
  }
  if (normalized === "ARCHIVED" || normalized === "DELETED") {
    return (
      <Badge variant="outline" className="text-[10px] text-muted-foreground">
        Archived
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      {status}
    </Badge>
  );
}

export function MetaHierarchySyncPanel({
  hierarchy,
  syncStatus,
  selectedTarget,
  onSelectTarget,
  onSyncCompleted,
  canManage,
}: MetaHierarchySyncPanelProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all" | "active" | "archived">("all");
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [syncError, setSyncError] = React.useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = React.useState<string[]>([]);
  const [syncSuccess, setSyncSuccess] = React.useState<string | null>(null);

  const [expandedAccounts, setExpandedAccounts] = React.useState<Record<string, boolean>>(() =>
    hierarchy.adAccounts.length > 0 ? { [hierarchy.adAccounts[0].id]: true } : {}
  );
  const [expandedCampaigns, setExpandedCampaigns] = React.useState<Record<string, boolean>>({});
  const [expandedAdSets, setExpandedAdSets] = React.useState<Record<string, boolean>>({});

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
      const response = await fetch("/api/integrations/meta/sync", {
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
            campaignsUpserted?: number;
            adSetsUpserted?: number;
            adsUpserted?: number;
            leadFormsUpserted?: number;
          };
        };
      } | null;

      if (!response.ok || !payload?.status) {
        setSyncError(
          payload?.message ?? "Failed to synchronize Meta advertising metadata. Please try again."
        );
        return;
      }

      const s = payload.data?.summary;
      setSyncSuccess(
        `Synced ${s?.campaignsUpserted ?? 0} campaigns, ${s?.adSetsUpserted ?? 0} ad sets, ${s?.adsUpserted ?? 0} ads, and ${s?.leadFormsUpserted ?? 0} lead forms.`
      );
      if (payload.data?.warnings && payload.data.warnings.length > 0) {
        setSyncWarnings(payload.data.warnings);
      }

      await onSyncCompleted();
    } catch {
      setSyncError("Network error while synchronizing Meta metadata. Please try again.");
    } finally {
      setIsSyncing(false);
    }
  }

  const query = searchQuery.trim().toLowerCase();

  function matchesStatus(status: string): boolean {
    const upper = status.toUpperCase();
    if (statusFilter === "active") return upper !== "ARCHIVED" && upper !== "DELETED";
    if (statusFilter === "archived") return upper === "ARCHIVED" || upper === "DELETED";
    return true;
  }

  const toggleAccount = (id: string) =>
    setExpandedAccounts((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleCampaign = (id: string) =>
    setExpandedCampaigns((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleAdSet = (id: string) =>
    setExpandedAdSets((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <Card className="border-border/80 shadow-2xs">
      <CardHeader className="pb-3 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <FolderTree className="h-4 w-4 text-primary" />
              <span>Meta Advertising Hierarchy</span>
            </CardTitle>
            <CardDescription className="text-xs mt-0.5">
              Expand campaigns and ads to configure independent assignment rules or inspect synced Lead Forms.
            </CardDescription>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link href="/advertising/integrations/meta">
              <Button variant="outline" size="sm" className="text-xs h-8 gap-1.5">
                <span>Manage Assets</span>
                <ExternalLink className="h-3 w-3" />
              </Button>
            </Link>

            {canManage && (
              <Button
                type="button"
                size="sm"
                className="text-xs h-8 gap-1.5"
                disabled={!isConnected || isSyncing}
                onClick={() => void handleSync()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                <span>{isSyncing ? "Syncing..." : "Sync Meta Metadata"}</span>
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
          <div className="text-muted-foreground text-[11px]">
            {hierarchy.adAccounts.length} Ad Accounts · {hierarchy.pages.length} Pages
          </div>
        </div>

        {!isConnected && (
          <Alert>
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs flex flex-wrap items-center justify-between gap-2">
              <span>
                Meta Business is {syncStatus.connectionStatus === "expired" ? "expired and needs reconnection" : "not connected"}.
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
              <div className="font-medium">Partial sync warnings (existing records preserved):</div>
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
              placeholder="Search campaigns, ad sets, ads, or lead forms..."
              className="pl-8 h-8 text-xs"
              aria-label="Search advertising hierarchy"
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
        {hierarchy.adAccounts.length === 0 && hierarchy.pages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center space-y-2">
            <Megaphone className="h-6 w-6 text-muted-foreground mx-auto" />
            <p className="text-sm font-medium">No Meta advertising metadata synced yet</p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Select your AHS Facebook Pages and Ad Accounts in{" "}
              <Link href="/advertising/integrations/meta" className="underline text-foreground">
                Meta Connected Assets
              </Link>
              , then click <strong>Sync Meta Metadata</strong> to load campaigns, ad sets, ads, and lead forms.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Ad Accounts -> Campaigns -> Ad Sets -> Ads */}
            {hierarchy.adAccounts.map((account) => {
              const filteredCampaigns = account.campaigns.filter((camp) => {
                if (!matchesStatus(camp.status)) return false;
                if (!query) return true;
                if (
                  camp.name.toLowerCase().includes(query) ||
                  camp.externalCampaignId.toLowerCase().includes(query) ||
                  account.name.toLowerCase().includes(query)
                ) {
                  return true;
                }
                return camp.adSets.some(
                  (gs) =>
                    gs.name.toLowerCase().includes(query) ||
                    gs.ads.some((ad) => ad.name.toLowerCase().includes(query))
                );
              });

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
                        <div className="text-xs font-semibold truncate">
                          {account.name}{" "}
                          <span className="text-muted-foreground font-normal">
                            ({account.externalAccountId})
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {account.businessName ? `${account.businessName} · ` : ""}
                          {account.currency} · {filteredCampaigns.length} campaigns
                        </div>
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {account.status}
                    </Badge>
                  </button>

                  {isAccExpanded && (
                    <div className="divide-y divide-border/60">
                      {filteredCampaigns.length === 0 ? (
                        <div className="px-4 py-4 text-xs text-muted-foreground">
                          No campaigns match the current filter in this Ad Account.
                        </div>
                      ) : (
                        filteredCampaigns.map((camp) => {
                          const isCampExpanded = Boolean(expandedCampaigns[camp.id] || query);
                          const isCampSelected =
                            selectedTarget.type === "campaign" && selectedTarget.id === camp.id;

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
                                    aria-label={`Toggle ad sets for ${camp.name}`}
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
                                      <StatusBadge status={camp.effectiveStatus ?? camp.status} />
                                      {camp.objective && (
                                        <Badge variant="secondary" className="text-[10px]">
                                          {camp.objective}
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-muted-foreground">
                                      ID: {camp.externalCampaignId} · {camp.adSets.length} Ad Sets
                                    </div>
                                  </div>
                                </div>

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
                              </div>

                              {/* Ad Sets */}
                              {isCampExpanded && (
                                <div className="pl-9 pr-3 pb-2 space-y-1.5">
                                  {camp.adSets.filter((gs) => matchesStatus(gs.status)).length === 0 ? (
                                    <div className="text-[11px] text-muted-foreground py-1.5 pl-2">
                                      No ad sets synced for this campaign.
                                    </div>
                                  ) : (
                                    camp.adSets
                                      .filter((gs) => matchesStatus(gs.status))
                                      .map((adSet) => {
                                        const isSetExpanded = Boolean(
                                          expandedAdSets[adSet.id] || query
                                        );
                                        const visibleAds = adSet.ads.filter((a) =>
                                          matchesStatus(a.status)
                                        );

                                        return (
                                          <div
                                            key={adSet.id}
                                            className="rounded border border-border/60 bg-muted/15"
                                          >
                                            <button
                                              type="button"
                                              onClick={() => toggleAdSet(adSet.id)}
                                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-muted/30"
                                              aria-expanded={isSetExpanded}
                                            >
                                              <div className="flex items-center gap-1.5 min-w-0">
                                                {isSetExpanded ? (
                                                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                ) : (
                                                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                )}
                                                <Layers className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                <span className="text-xs font-medium truncate">
                                                  {adSet.name}
                                                </span>
                                                <StatusBadge
                                                  status={adSet.effectiveStatus ?? adSet.status}
                                                />
                                              </div>
                                              <span className="text-[11px] text-muted-foreground shrink-0">
                                                {visibleAds.length} Ads
                                              </span>
                                            </button>

                                            {isSetExpanded && (
                                              <div className="border-t border-border/50 divide-y divide-border/40">
                                                {visibleAds.length === 0 ? (
                                                  <div className="px-4 py-2 text-[11px] text-muted-foreground">
                                                    No ads in this ad set.
                                                  </div>
                                                ) : (
                                                  visibleAds.map((ad) => {
                                                    const isAdSelected =
                                                      selectedTarget.type === "ad" &&
                                                      selectedTarget.id === ad.id;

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
                                                            <StatusBadge
                                                              status={ad.effectiveStatus ?? ad.status}
                                                            />
                                                            {(ad.leadFormName || ad.externalFormId) && (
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
                                                          <div className="text-[11px] text-muted-foreground">
                                                            Ad ID: {ad.externalAdId}
                                                          </div>
                                                        </div>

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
                                                                adSetName: adSet.name,
                                                              })
                                                            }
                                                          >
                                                            Rules
                                                          </Button>
                                                        </div>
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
                    </div>
                  )}
                </div>
              );
            })}

            {/* Pages & Lead Forms */}
            {hierarchy.pages.length > 0 && (
              <div className="rounded-lg border border-border/80 overflow-hidden">
                <div className="bg-muted/40 px-3 py-2 text-xs font-semibold flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  <span>Connected Pages & Lead Forms</span>
                </div>
                <div className="divide-y divide-border/60">
                  {hierarchy.pages.map((page) => {
                    const forms = page.leadForms.filter(
                      (f) =>
                        matchesStatus(f.status) &&
                        (!query ||
                          f.name.toLowerCase().includes(query) ||
                          f.externalFormId.toLowerCase().includes(query) ||
                          page.name.toLowerCase().includes(query))
                    );

                    return (
                      <div key={page.id} className="p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-medium">
                            {page.name}{" "}
                            <span className="text-muted-foreground font-normal">
                              ({page.externalAccountId})
                            </span>
                          </div>
                          <Badge variant="outline" className="text-[10px]">
                            {forms.length} Lead Forms
                          </Badge>
                        </div>
                        {forms.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {forms.map((form) => (
                              <div
                                key={form.id}
                                className="flex items-center justify-between gap-2 rounded border border-border/60 px-2.5 py-1.5 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="font-medium truncate">{form.name}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    ID: {form.externalFormId}
                                    {form.locale ? ` · ${form.locale}` : ""}
                                  </div>
                                </div>
                                <StatusBadge status={form.status} />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
