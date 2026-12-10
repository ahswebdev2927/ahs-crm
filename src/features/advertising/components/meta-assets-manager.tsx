"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BellOff,
  Building2,
  CheckCircle2,
  ExternalLink,
  Megaphone,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { MetaDiscoveryResult } from "../services/meta-discovery.service";
import type { MetaPageWebhookSubscription } from "../schemas/meta-discovery.schema";

interface MetaAssetsManagerProps {
  initialConnectionStatus: "connected" | "disconnected" | "expired" | "error" | "missing";
  canManage: boolean;
  embedded?: boolean;
}

export function MetaAssetsManager({
  initialConnectionStatus,
  canManage,
  embedded = false,
}: MetaAssetsManagerProps) {
  const router = useRouter();
  const [discovery, setDiscovery] = React.useState<MetaDiscoveryResult | null>(null);
  const [selectedPageIds, setSelectedPageIds] = React.useState<string[]>([]);
  const [selectedAdAccountIds, setSelectedAdAccountIds] = React.useState<string[]>([]);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<
    "all" | "configured" | "selected" | "unselected"
  >("all");
  const [assetTab, setAssetTab] = React.useState<"businesses" | "pages" | "adAccounts">(
    "businesses"
  );
  const [isLoading, setIsLoading] = React.useState(
    canManage && initialConnectionStatus === "connected"
  );
  const [isSaving, setIsSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [errorCode, setErrorCode] = React.useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = React.useState<string | null>(null);
  const [pageSubLoading, setPageSubLoading] = React.useState<
    Record<string, "subscribe" | "unsubscribe" | "verify" | undefined>
  >({});
  const [pageSubFeedback, setPageSubFeedback] = React.useState<
    Record<
      string,
      { type: "success" | "error"; message: string; errorCode?: string | null } | undefined
    >
  >({});

  const fetchAndApplyDiscovery = React.useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/integrations/meta/assets", {
        method: "GET",
        cache: "no-store",
        signal,
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        code?: string;
        data?: MetaDiscoveryResult;
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        setErrorMsg(payload?.message ?? "Failed to discover Meta assets.");
        setErrorCode(payload?.code ?? null);
        return;
      }

      setDiscovery(payload.data);
      setSelectedPageIds(
        payload.data.pages.filter((p) => p.isSelected).map((p) => p.externalId)
      );
      setSelectedAdAccountIds(
        payload.data.adAccounts.filter((a) => a.isSelected).map((a) => a.externalId)
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setErrorMsg("Network error while discovering Meta assets. Please try again.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadDiscovery = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setErrorCode(null);
    await fetchAndApplyDiscovery();
  }, [fetchAndApplyDiscovery]);

  React.useEffect(() => {
    if (!canManage || initialConnectionStatus !== "connected") {
      return;
    }
    const controller = new AbortController();
    fetch("/api/integrations/meta/assets", {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => null)) as {
          status?: boolean;
          message?: string;
          code?: string;
          data?: MetaDiscoveryResult;
        } | null;

        if (!response.ok || !payload?.status || !payload.data) {
          setErrorMsg(payload?.message ?? "Failed to discover Meta assets.");
          setErrorCode(payload?.code ?? null);
          return;
        }

        setDiscovery(payload.data);
        setSelectedPageIds(
          payload.data.pages.filter((p) => p.isSelected).map((p) => p.externalId)
        );
        setSelectedAdAccountIds(
          payload.data.adAccounts.filter((a) => a.isSelected).map((a) => a.externalId)
        );
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setErrorMsg("Network error while discovering Meta assets. Please try again.");
      })
      .finally(() => {
        setIsLoading(false);
      });

    return () => controller.abort();
  }, [canManage, initialConnectionStatus]);

  async function handleSaveChanges() {
    if (!discovery || !discovery.canSaveSelection) return;

    setIsSaving(true);
    setErrorMsg(null);
    setErrorCode(null);
    setSaveSuccess(null);

    try {
      const response = await fetch("/api/integrations/meta/assets", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedPageIds,
          selectedAdAccountIds,
          expectedRevision: discovery.revision,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        code?: string;
        data?: { revision: number; connectedCount: number; disconnectedCount: number };
      } | null;

      if (!response.ok || !payload?.status) {
        setErrorMsg(payload?.message ?? "Failed to save Meta asset selections.");
        setErrorCode(payload?.code ?? null);
        return;
      }

      setSaveSuccess(
        `Saved ${selectedPageIds.length} Facebook Page(s) and ${selectedAdAccountIds.length} Ad Account(s).`
      );
      await loadDiscovery();
      router.refresh();
    } catch {
      setErrorMsg("Network error while saving Meta asset selections.");
    } finally {
      setIsSaving(false);
    }
  }

  function togglePage(externalId: string) {
    setSaveSuccess(null);
    setSelectedPageIds((prev) =>
      prev.includes(externalId)
        ? prev.filter((id) => id !== externalId)
        : [...prev, externalId]
    );
  }

  function toggleAdAccount(externalId: string) {
    setSaveSuccess(null);
    setSelectedAdAccountIds((prev) =>
      prev.includes(externalId)
        ? prev.filter((id) => id !== externalId)
        : [...prev, externalId]
    );
  }

  async function handlePageWebhookAction(
    pageExternalId: string,
    action: "subscribe" | "unsubscribe" | "verify"
  ) {
    setPageSubLoading((prev) => ({ ...prev, [pageExternalId]: action }));
    setPageSubFeedback((prev) => ({ ...prev, [pageExternalId]: undefined }));

    try {
      const response = await fetch("/api/integrations/meta/webhooks/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageExternalId, action }),
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        errorCode?: string;
        code?: string;
        data?: {
          pageExternalId: string;
          pageName: string;
          subscription: MetaPageWebhookSubscription;
        };
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        const errCode = payload?.errorCode ?? payload?.code ?? null;
        const message =
          payload?.message ?? "Failed to update Facebook Page webhook subscription.";
        setDiscovery((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pages: prev.pages.map((p) =>
              p.externalId === pageExternalId
                ? {
                    ...p,
                    webhookSubscription: {
                      status: "error",
                      subscribedFields: p.webhookSubscription?.subscribedFields ?? [],
                      checkedAt: new Date().toISOString(),
                      errorMessage: message,
                    },
                  }
                : p
            ),
          };
        });
        setPageSubFeedback((prev) => ({
          ...prev,
          [pageExternalId]: { type: "error", message, errorCode: errCode },
        }));
        router.refresh();
        return;
      }

      const updatedSubscription = payload.data.subscription;
      setDiscovery((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          pages: prev.pages.map((p) =>
            p.externalId === pageExternalId
              ? { ...p, webhookSubscription: updatedSubscription }
              : p
          ),
        };
      });

      if (updatedSubscription.status === "verification_failed") {
        setPageSubFeedback((prev) => ({
          ...prev,
          [pageExternalId]: {
            type: "error",
            message:
              updatedSubscription.errorMessage ??
              "Subscription verification failed on Meta Graph API.",
          },
        }));
      } else {
        const successLabel =
          action === "subscribe"
            ? "Subscribed to leadgen webhooks and verified."
            : action === "unsubscribe"
              ? "Unsubscribed from leadgen webhooks and verified."
              : updatedSubscription.status === "subscribed"
                ? "Verified: Page is subscribed to leadgen webhooks."
                : "Verified: Page is not currently subscribed.";
        setPageSubFeedback((prev) => ({
          ...prev,
          [pageExternalId]: { type: "success", message: successLabel },
        }));
      }

      router.refresh();
    } catch {
      setPageSubFeedback((prev) => ({
        ...prev,
        [pageExternalId]: {
          type: "error",
          message: "Network error while updating webhook subscription.",
        },
      }));
    } finally {
      setPageSubLoading((prev) => ({ ...prev, [pageExternalId]: undefined }));
    }
  }

  if (!canManage) {
    return (
      <Alert variant="destructive">
        <ShieldAlert className="h-4 w-4" />
        <AlertDescription className="text-xs">
          You need <code className="font-mono">advertising:manage</code> permission to discover or manage Meta assets.
        </AlertDescription>
      </Alert>
    );
  }

  if (initialConnectionStatus !== "connected") {
    return (
      <Card className="border-border/80">
        <CardHeader>
          <CardTitle className="text-base">Meta Connection Required</CardTitle>
          <CardDescription className="text-xs">
            Connect or reconnect Meta via OAuth before discovering Businesses, Facebook Pages, and Ad Accounts.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <Link href="/advertising/integrations">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Integrations</span>
            </Button>
          </Link>
          <a href="/api/integrations/meta/connect">
            <Button size="sm" className="text-xs gap-1.5">
              <span>Connect Meta</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
        </CardContent>
      </Card>
    );
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchesStatusFilter = (isSelected: boolean, persistedStatus: string | null) => {
    const isConfigured = persistedStatus === "connected";
    switch (statusFilter) {
      case "configured":
        return isConfigured;
      case "selected":
        return isSelected;
      case "unselected":
        return !isSelected;
      default:
        return true;
    }
  };

  const filteredBusinesses = (discovery?.businesses ?? []).filter(
    (b) =>
      !normalizedQuery ||
      b.name.toLowerCase().includes(normalizedQuery) ||
      b.id.toLowerCase().includes(normalizedQuery)
  );
  const filteredPages = (discovery?.pages ?? []).filter(
    (p) =>
      matchesStatusFilter(selectedPageIds.includes(p.externalId), p.persistedStatus) &&
      (!normalizedQuery ||
        p.name.toLowerCase().includes(normalizedQuery) ||
        p.externalId.toLowerCase().includes(normalizedQuery) ||
        (p.businessName?.toLowerCase().includes(normalizedQuery) ?? false))
  );
  const filteredAdAccounts = (discovery?.adAccounts ?? []).filter(
    (a) =>
      matchesStatusFilter(selectedAdAccountIds.includes(a.externalId), a.persistedStatus) &&
      (!normalizedQuery ||
        a.name.toLowerCase().includes(normalizedQuery) ||
        a.externalId.toLowerCase().includes(normalizedQuery) ||
        (a.businessName?.toLowerCase().includes(normalizedQuery) ?? false))
  );

  const hasIncompleteDiscovery = Boolean(discovery && !discovery.discoveryComplete);
  const hasTruncation = Boolean(
    discovery && (discovery.sources.pages.truncated || discovery.sources.adAccounts.truncated)
  );

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      {!embedded ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/advertising/integrations">
              <Button variant="outline" size="sm" className="text-xs gap-1.5">
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Integrations</span>
              </Button>
            </Link>
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Meta Connected Assets</h1>
              <p className="text-xs text-muted-foreground">
                Select AHS Facebook Pages and Ad Accounts to enable for campaign sync and Lead Ads retrieval.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link href="/advertising/campaigns">
              <Button variant="outline" size="sm" className="text-xs gap-1.5">
                <span>Campaigns & Sync</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs gap-1.5 shrink-0"
              onClick={() => void loadDiscovery()}
              disabled={isLoading || isSaving}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
              <span>Refresh Discovery</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              Asset Discovery &amp; Webhook Subscriptions
            </h2>
            <p className="text-xs text-muted-foreground">
              Select AHS Facebook Pages and Ad Accounts and manage per-page Lead Ads webhooks.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5 shrink-0 self-start sm:self-auto"
            onClick={() => void loadDiscovery()}
            disabled={isLoading || isSaving}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
            <span>Refresh Discovery</span>
          </Button>
        </div>
      )}

      {/* Feedback & Safeguard Alerts */}
      {saveSuccess && (
        <Alert className="border-emerald-500/40 bg-emerald-500/10 py-2.5">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <AlertDescription className="text-xs text-emerald-800 dark:text-emerald-300">
            {saveSuccess}
          </AlertDescription>
        </Alert>
      )}

      {errorMsg && (
        <Alert variant="destructive">
          <XCircle className="h-4 w-4" />
          <AlertDescription className="text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span>{errorMsg}</span>
            {errorCode === "META_TOKEN_EXPIRED" ? (
              <a href="/api/integrations/meta/connect">
                <Button size="sm" variant="outline" className="text-xs h-7">
                  Reconnect Meta
                </Button>
              </a>
            ) : errorCode === "META_ASSETS_CONFLICT" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-xs h-7"
                onClick={() => void loadDiscovery()}
              >
                Reload Latest
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      )}

      {hasIncompleteDiscovery && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs space-y-1">
            <div className="font-medium">
              {hasTruncation
                ? "Discovery reached the maximum pagination limit. Saving changes is disabled to prevent disconnecting unseen assets."
                : "Partial discovery failure from Meta Graph API. Saving changes is disabled so existing connected assets remain intact."}
            </div>
            {discovery?.sources.pages.error && (
              <div>Pages: {discovery.sources.pages.error}</div>
            )}
            {discovery?.sources.adAccounts.error && (
              <div>Ad Accounts: {discovery.sources.adAccounts.error}</div>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Loading Skeleton */}
      {isLoading && !discovery && (
        <div className="grid grid-cols-1 gap-4">
          <Card className="border-border/80">
            <CardContent className="py-10 text-center text-xs text-muted-foreground">
              Discovering accessible Meta Businesses, Facebook Pages, and Ad Accounts...
            </CardContent>
          </Card>
        </div>
      )}

      {discovery && (
        <>
          {/* Search & Status Filter */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-sm">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search businesses, pages, or ad accounts..."
                className="pl-8 h-8 text-xs"
                aria-label="Filter Meta assets"
              />
            </div>

            {assetTab !== "businesses" && (
              <Select
                value={statusFilter}
                onValueChange={(val) => {
                  if (
                    val === "all" ||
                    val === "configured" ||
                    val === "selected" ||
                    val === "unselected"
                  ) {
                    setStatusFilter(val);
                  }
                }}
              >
                <SelectTrigger className="h-8 w-[160px] text-xs" aria-label="Filter by selection status">
                  <SelectValue placeholder="Filter status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Discovered</SelectItem>
                  <SelectItem value="configured">Configured</SelectItem>
                  <SelectItem value="selected">Selected</SelectItem>
                  <SelectItem value="unselected">Unselected</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>

          <Tabs
            value={assetTab}
            onValueChange={(val) => {
              if (val === "businesses" || val === "pages" || val === "adAccounts") {
                setAssetTab(val);
              }
            }}
            className="space-y-4"
          >
            <TabsList className="w-full sm:w-fit">
              <TabsTrigger value="businesses" className="text-xs gap-1.5">
                <Building2 className="h-3.5 w-3.5" />
                <span>Businesses ({discovery.businesses.length})</span>
              </TabsTrigger>
              <TabsTrigger value="pages" className="text-xs gap-1.5">
                <span>Facebook Pages ({selectedPageIds.length}/{discovery.pages.length})</span>
              </TabsTrigger>
              <TabsTrigger value="adAccounts" className="text-xs gap-1.5">
                <Megaphone className="h-3.5 w-3.5" />
                <span>Ad Accounts ({selectedAdAccountIds.length}/{discovery.adAccounts.length})</span>
              </TabsTrigger>
            </TabsList>

            {/* Sub-Tab 1: Businesses */}
            <TabsContent value="businesses" className="mt-0">
              <Card className="border-border/80 shadow-2xs">
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-sm font-semibold">Meta Businesses</CardTitle>
                    <Badge variant="outline" className="text-[10px]">
                      {discovery.businessDiscoveryMode === "full"
                        ? "Business Portfolio Scope"
                        : "Derived from Assets"}
                    </Badge>
                  </div>
                  <CardDescription className="text-xs">
                    {discovery.businessDiscoveryMode === "full"
                      ? "Business Portfolios accessible to your Meta user and their associated assets."
                      : "Business context derived from accessible Pages and Ad Accounts."}
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-0">
                  {filteredBusinesses.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-4 text-center">
                      {normalizedQuery
                        ? "No Meta Businesses matched your search."
                        : "No Business Portfolio metadata returned — assets are grouped under Direct / Personal Assets."}
                    </p>
                  ) : (
                    <div className="rounded-md border border-border/80 overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Business Name</TableHead>
                            <TableHead className="text-xs">Business ID</TableHead>
                            <TableHead className="text-xs">Ownership</TableHead>
                            <TableHead className="text-xs">Associated Pages</TableHead>
                            <TableHead className="text-xs">Associated Ad Accounts</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredBusinesses.map((biz) => {
                            const bizPages = discovery.pages.filter((p) => p.businessId === biz.id);
                            const bizAccounts = discovery.adAccounts.filter(
                              (a) => a.businessId === biz.id
                            );
                            return (
                              <TableRow key={biz.id}>
                                <TableCell className="text-xs font-medium">{biz.name}</TableCell>
                                <TableCell className="text-[11px] font-mono text-muted-foreground">
                                  {biz.id}
                                </TableCell>
                                <TableCell className="text-xs text-muted-foreground">
                                  {discovery.businessDiscoveryMode === "full"
                                    ? "Business Portfolio"
                                    : "Asset-Derived"}
                                </TableCell>
                                <TableCell className="text-xs tabular-nums">
                                  {bizPages.length} ({bizPages.filter((p) => p.isSelected).length} selected)
                                </TableCell>
                                <TableCell className="text-xs tabular-nums">
                                  {bizAccounts.length} ({bizAccounts.filter((a) => a.isSelected).length} selected)
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            {/* Sub-Tab 2: Facebook Pages */}
            <TabsContent value="pages" className="mt-0">
              <Card className="border-border/80 shadow-2xs">
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm font-semibold">Facebook Pages</CardTitle>
                      <CardDescription className="text-xs">
                        Pages require a Page Access Token plus MANAGE and ADVERTISE tasks for Lead Ads.
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {selectedPageIds.length} selected
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pt-0 space-y-2">
                  {!discovery.sources.pages.ok ? (
                    <p className="text-xs text-destructive">
                      Unable to load Facebook Pages: {discovery.sources.pages.error}
                    </p>
                  ) : filteredPages.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-4 text-center">
                      {normalizedQuery || statusFilter !== "all"
                        ? "No Facebook Pages matched your current filter."
                        : "No Facebook Pages were returned for this Meta account."}
                    </p>
                  ) : (
                    <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                      {filteredPages.map((page) => {
                        const checked = selectedPageIds.includes(page.externalId);
                        const selectable = page.leadAdsEligible;
                        const checkboxId = `meta-page-${page.externalId}`;
                        const isPersistedConnected =
                          page.persistedStatus === "connected" && page.leadAdsEligible;
                        const selectionStateBadge =
                          page.persistedStatus === "connected" && checked
                            ? {
                                label: "Configured",
                                className:
                                  "bg-emerald-500/15 text-emerald-700 border-emerald-500/30",
                              }
                            : page.persistedStatus === "connected" && !checked
                              ? {
                                  label: "Pending Removal",
                                  className:
                                    "bg-amber-500/15 text-amber-700 border-amber-500/30",
                                }
                              : checked
                                ? {
                                    label: "Selected (Unsaved)",
                                    className:
                                      "bg-blue-500/15 text-blue-700 border-blue-500/30",
                                  }
                                : {
                                    label: "Discovered",
                                    className: "bg-muted text-muted-foreground border-border/70",
                                  };
                        const subStatus = page.webhookSubscription?.status ?? "not_subscribed";
                        const activeAction = pageSubLoading[page.externalId];
                        const feedback = pageSubFeedback[page.externalId];
                        const persistedSubError =
                          !feedback &&
                          (subStatus === "error" || subStatus === "verification_failed")
                            ? page.webhookSubscription?.errorMessage
                            : null;

                        const webhookBadge =
                          subStatus === "subscribed"
                            ? {
                                label: "Webhook: Subscribed",
                                className:
                                  "bg-emerald-500/15 text-emerald-700 border-emerald-500/30",
                              }
                            : subStatus === "verification_failed"
                              ? {
                                  label: "Webhook: Verification Failed",
                                  className:
                                    "bg-amber-500/15 text-amber-700 border-amber-500/30",
                                }
                              : subStatus === "error"
                                ? {
                                    label: "Webhook: Subscription Error",
                                    className:
                                      "bg-destructive/15 text-destructive border-destructive/30",
                                  }
                                : {
                                    label: "Webhook: Not Subscribed",
                                    className: "bg-muted text-muted-foreground border-border/70",
                                  };

                        return (
                          <div
                            key={page.externalId}
                            className={`flex flex-col gap-3 p-3 text-xs ${
                              selectable ? "hover:bg-muted/30" : "opacity-75 bg-muted/10"
                            }`}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <label
                                htmlFor={checkboxId}
                                className={`flex items-start gap-3 flex-1 ${
                                  selectable ? "cursor-pointer" : "cursor-not-allowed"
                                }`}
                              >
                                <Checkbox
                                  id={checkboxId}
                                  checked={checked}
                                  disabled={!selectable || isSaving || !discovery.canSaveSelection}
                                  onCheckedChange={() => {
                                    if (selectable) togglePage(page.externalId);
                                  }}
                                  aria-label={`Select Facebook Page ${page.name}`}
                                />
                                <div className="space-y-1">
                                  <div className="font-medium text-foreground flex flex-wrap items-center gap-2">
                                    <span>{page.name}</span>
                                    <span className="text-[10px] font-mono text-muted-foreground">
                                      {page.externalId}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                                    {page.category && <span>Category: {page.category}</span>}
                                    <span>Business: {page.businessName ?? "Direct / Personal"}</span>
                                    <span>
                                      Tasks: {page.tasks.length > 0 ? page.tasks.join(", ") : "None"}
                                    </span>
                                  </div>
                                  {(!page.generalReady || !page.leadAdsEligible) && (
                                    <p className="text-[11px] text-amber-700">
                                      {page.leadAdsEligibilityReason ?? page.generalReadinessReason}
                                    </p>
                                  )}
                                </div>
                              </label>

                              <div className="flex flex-wrap items-center gap-1.5 sm:justify-end shrink-0">
                                <Badge className={`text-[10px] ${selectionStateBadge.className}`}>
                                  {selectionStateBadge.label}
                                </Badge>
                                <Badge
                                  className={`text-[10px] ${
                                    page.leadAdsEligible
                                      ? "bg-emerald-500/15 text-emerald-700 border-emerald-500/30"
                                      : "bg-amber-500/15 text-amber-700 border-amber-500/30"
                                  }`}
                                >
                                  {page.leadAdsEligible ? "Lead Ads Ready" : "Ineligible"}
                                </Badge>
                                {isPersistedConnected && (
                                  <Badge className={`text-[10px] ${webhookBadge.className}`}>
                                    {webhookBadge.label}
                                  </Badge>
                                )}
                              </div>
                            </div>

                            {isPersistedConnected ? (
                              <div className="pl-7 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-border/40 pt-2">
                                <div className="text-[11px] text-muted-foreground space-y-1">
                                  <div>
                                    Leadgen subscription{" "}
                                    {page.webhookSubscription?.checkedAt
                                      ? `last checked ${new Date(
                                          page.webhookSubscription.checkedAt
                                        ).toLocaleString("en-IN", {
                                          day: "2-digit",
                                          month: "short",
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        })}`
                                      : "not yet verified"}
                                    .
                                  </div>
                                  {feedback && (
                                    <div
                                      className={`flex flex-wrap items-center gap-2 ${
                                        feedback.type === "error"
                                          ? "text-destructive"
                                          : "text-emerald-700"
                                      }`}
                                    >
                                      <span>{feedback.message}</span>
                                      {feedback.errorCode === "META_TOKEN_EXPIRED" && (
                                        <a
                                          href="/api/integrations/meta/connect"
                                          className="underline font-medium"
                                        >
                                          Reconnect Meta
                                        </a>
                                      )}
                                    </div>
                                  )}
                                  {persistedSubError && (
                                    <div className="text-destructive">{persistedSubError}</div>
                                  )}
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  {subStatus === "subscribed" ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-7 text-[11px] gap-1 text-destructive hover:text-destructive"
                                      disabled={Boolean(activeAction) || isSaving}
                                      onClick={() =>
                                        void handlePageWebhookAction(page.externalId, "unsubscribe")
                                      }
                                    >
                                      <BellOff className="h-3 w-3" />
                                      <span>
                                        {activeAction === "unsubscribe"
                                          ? "Unsubscribing..."
                                          : "Unsubscribe"}
                                      </span>
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-7 text-[11px] gap-1"
                                      disabled={Boolean(activeAction) || isSaving}
                                      onClick={() =>
                                        void handlePageWebhookAction(page.externalId, "subscribe")
                                      }
                                    >
                                      <Bell className="h-3 w-3" />
                                      <span>
                                        {activeAction === "subscribe"
                                          ? "Subscribing..."
                                          : "Subscribe"}
                                      </span>
                                    </Button>
                                  )}

                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 text-[11px] gap-1"
                                    disabled={Boolean(activeAction) || isSaving}
                                    onClick={() =>
                                      void handlePageWebhookAction(page.externalId, "verify")
                                    }
                                  >
                                    <ShieldCheck
                                      className={`h-3 w-3 ${
                                        activeAction === "verify" ? "animate-pulse" : ""
                                      }`}
                                    />
                                    <span>
                                      {activeAction === "verify" ? "Verifying..." : "Verify"}
                                    </span>
                                  </Button>
                                </div>
                              </div>
                            ) : checked && selectable ? (
                              <div className="pl-7 text-[11px] text-muted-foreground">
                                Save connected assets to manage webhook subscription for this Page.
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            {/* Sub-Tab 3: Ad Accounts */}
            <TabsContent value="adAccounts" className="mt-0">
              <Card className="border-border/80 shadow-2xs">
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm font-semibold">Meta Ad Accounts</CardTitle>
                      <CardDescription className="text-xs">
                        Active Ad Accounts (status 1) can be selected for campaign synchronization.
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {selectedAdAccountIds.length} selected
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pt-0 space-y-2">
                  {!discovery.sources.adAccounts.ok ? (
                    <p className="text-xs text-destructive">
                      Unable to load Ad Accounts: {discovery.sources.adAccounts.error}
                    </p>
                  ) : filteredAdAccounts.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-4 text-center">
                      {normalizedQuery || statusFilter !== "all"
                        ? "No Meta Ad Accounts matched your current filter."
                        : "No Meta Ad Accounts were returned for this Meta account."}
                    </p>
                  ) : (
                    <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                      {filteredAdAccounts.map((account) => {
                        const checked = selectedAdAccountIds.includes(account.externalId);
                        const selectable = account.generalReady;
                        const selectionStateBadge =
                          account.persistedStatus === "connected" && checked
                            ? {
                                label: "Configured",
                                className:
                                  "bg-emerald-500/15 text-emerald-700 border-emerald-500/30",
                              }
                            : account.persistedStatus === "connected" && !checked
                              ? {
                                  label: "Pending Removal",
                                  className:
                                    "bg-amber-500/15 text-amber-700 border-amber-500/30",
                                }
                              : checked
                                ? {
                                    label: "Selected (Unsaved)",
                                    className:
                                      "bg-blue-500/15 text-blue-700 border-blue-500/30",
                                  }
                                : {
                                    label: "Discovered",
                                    className: "bg-muted text-muted-foreground border-border/70",
                                  };
                        return (
                          <label
                            key={account.externalId}
                            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 text-xs ${
                              selectable
                                ? "cursor-pointer hover:bg-muted/30"
                                : "opacity-75 cursor-not-allowed bg-muted/10"
                            }`}
                          >
                            <div className="flex items-start gap-3">
                              <Checkbox
                                checked={checked}
                                disabled={!selectable || isSaving || !discovery.canSaveSelection}
                                onCheckedChange={() => {
                                  if (selectable) toggleAdAccount(account.externalId);
                                }}
                                aria-label={`Select Ad Account ${account.name}`}
                              />
                              <div className="space-y-1">
                                <div className="font-medium text-foreground flex flex-wrap items-center gap-2">
                                  <span>{account.name}</span>
                                  <span className="text-[10px] font-mono text-muted-foreground">
                                    {account.externalId}
                                  </span>
                                </div>
                                <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                                  <span>Currency: {account.currency}</span>
                                  <span>Timezone: {account.timezone}</span>
                                  <span>Business: {account.businessName ?? "Direct / Personal"}</span>
                                </div>
                                {account.generalReadinessReason && (
                                  <p className="text-[11px] text-amber-700">
                                    {account.generalReadinessReason}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <Badge className={`text-[10px] ${selectionStateBadge.className}`}>
                                {selectionStateBadge.label}
                              </Badge>
                              <Badge
                                className={`text-[10px] ${
                                  account.generalReady
                                    ? "bg-emerald-500/15 text-emerald-700 border-emerald-500/30"
                                    : "bg-destructive/15 text-destructive border-destructive/30"
                                }`}
                              >
                                {account.accountStatusLabel}
                              </Badge>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>

          {/* Save Footer */}
          <Card className="border-border/80 bg-muted/20 shadow-2xs">
            <CardContent className="py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="text-xs text-muted-foreground">
                Selected: <strong className="text-foreground">{selectedPageIds.length}</strong> Page(s) and{" "}
                <strong className="text-foreground">{selectedAdAccountIds.length}</strong> Ad Account(s).
              </div>
              <Button
                type="button"
                size="sm"
                className="text-xs gap-1.5"
                disabled={isSaving || isLoading || !discovery.canSaveSelection}
                onClick={() => void handleSaveChanges()}
              >
                <Save className="h-3.5 w-3.5" />
                <span>{isSaving ? "Saving changes..." : "Save connected assets"}</span>
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
