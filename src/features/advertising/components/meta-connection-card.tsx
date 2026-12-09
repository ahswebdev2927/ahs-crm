"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ExternalLink,
  Megaphone,
  RefreshCw,
  Settings2,
  Unlink,
  XCircle,
} from "lucide-react";

export interface MetaWebhookSummaryData {
  configured: boolean;
  subscribedPagesCount: number;
  connectedPagesCount: number;
  subscriptionCounts: {
    subscribed: number;
    notSubscribed: number;
    verificationFailed: number;
    error: number;
  };
  eventCounts: {
    queued: number;
    ignored: number;
    processed: number;
    failed: number;
    total: number;
  };
  pendingJobsCount: number;
  lastEventAt: Date | string | null;
}

export interface MetaHealthSummaryData {
  healthState:
    | "healthy"
    | "rate_limited"
    | "expired"
    | "permission_required"
    | "error"
    | "disconnected";
  failedJobsCount: number;
  failedLeadsCount: number;
  lastSyncAt: Date | string | null;
}

export interface MetaConnectionCardData {
  id: string;
  name: string;
  status: "connected" | "disconnected" | "expired" | "error";
  tokenExpiresAt: Date | string | null;
  errorMessage: string | null;
  connectedByName: string | null;
  meta: {
    metaUserName: string;
    grantedScopes: string[];
    dataAccessExpiresAt: number | null;
  } | null;
  connectedAssets: {
    businesses: Array<{ id: string; name: string }>;
    pages: Array<{ id: string; externalAccountId: string; name: string }>;
    adAccounts: Array<{ id: string; externalAccountId: string; name: string; currency: string }>;
  } | null;
  webhookSummary?: MetaWebhookSummaryData | null;
  healthSummary?: MetaHealthSummaryData | null;
}

interface MetaConnectionCardProps {
  connection: MetaConnectionCardData | null;
  canManage: boolean;
  oauthStatus: "connected" | "error" | null;
  oauthReason: string | null;
}

const ERROR_REASON_MESSAGES: Record<string, string> = {
  META_OAUTH_DENIED: "Meta authorization was cancelled or denied. Try connecting again when ready.",
  META_STATE_EXPIRED: "Your OAuth session expired before completion. Start the connection again.",
  META_STATE_REPLAY: "That authorization link was already used. Start a fresh Meta connection.",
  META_STATE_MISSING: "OAuth session state was missing. Please initiate the connection from CRM.",
  META_STATE_MISMATCH: "OAuth session verification failed. Please restart the connection.",
  META_STATE_USER_MISMATCH: "This OAuth callback belongs to a different CRM user session.",
  META_PERMISSIONS_MISSING: "Required Meta Lead Ads permissions were not granted. Please approve all requested permissions.",
  META_TOKEN_INVALID: "Meta token validation failed or App ID did not match. Check app configuration.",
  META_CONFIG_ERROR: "Meta OAuth server credentials are not configured yet.",
  META_GRAPH_API_TIMEOUT: "Timed out reaching Meta Graph API. Please try again.",
};

function formatDateLabel(value: Date | string | number | null): string {
  if (!value) return "—";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatDateTimeLabel(value: Date | string | number | null): string {
  if (!value) return "No events received";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderHealthBadge(healthState: MetaHealthSummaryData["healthState"]) {
  switch (healthState) {
    case "healthy":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
          Healthy
        </Badge>
      );
    case "rate_limited":
      return (
        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-[10px]">
          Rate Limited
        </Badge>
      );
    case "expired":
      return (
        <Badge variant="destructive" className="text-[10px]">
          Token Expired
        </Badge>
      );
    case "permission_required":
      return (
        <Badge variant="destructive" className="text-[10px]">
          Permission Required
        </Badge>
      );
    case "error":
      return (
        <Badge variant="destructive" className="text-[10px]">
          Error
        </Badge>
      );
    default:
      return (
        <Badge variant="secondary" className="text-[10px]">
          Disconnected
        </Badge>
      );
  }
}

export function MetaConnectionCard({
  connection,
  canManage,
  oauthStatus,
  oauthReason,
}: MetaConnectionCardProps) {
  const router = useRouter();
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [isDisconnecting, setIsDisconnecting] = React.useState(false);
  const [disconnectError, setDisconnectError] = React.useState<string | null>(null);

  const status = connection?.status ?? "disconnected";
  const isConnected = status === "connected";
  const needsReconnect = status === "expired" || status === "error";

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
      router.replace("/advertising/integrations");
      router.refresh();
    } catch {
      setDisconnectError("Network error while disconnecting Meta integration.");
    } finally {
      setIsDisconnecting(false);
    }
  }

  const errorBannerText =
    oauthStatus === "error"
      ? ERROR_REASON_MESSAGES[oauthReason ?? ""] ??
        "Unable to complete Meta authorization. Please try connecting again."
      : null;

  return (
    <>
      <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
        <CardHeader>
          <div className="flex items-center justify-between mb-1">
            <div className="h-10 w-10 rounded-lg bg-blue-100 dark:bg-blue-950 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Megaphone className="h-5 w-5" />
            </div>

            {isConnected ? (
              <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                <CheckCircle2 className="h-3 w-3" />
                <span>Connected</span>
              </Badge>
            ) : needsReconnect ? (
              <Badge variant="destructive" className="text-[10px] gap-1">
                <AlertTriangle className="h-3 w-3" />
                <span>{status === "expired" ? "Expired" : "Error"}</span>
              </Badge>
            ) : (
              <Badge variant="secondary" className="text-[10px]">
                Disconnected
              </Badge>
            )}
          </div>

          <CardTitle className="text-base font-semibold">Meta Lead Ads</CardTitle>
          <CardDescription className="text-xs">
            Connect AHS Meta Business Suite assets via OAuth to automatically retrieve instant lead forms in real-time.
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-0 space-y-4">
          {oauthStatus === "connected" && (
            <Alert className="border-emerald-500/40 bg-emerald-500/10 py-2.5">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <AlertDescription className="text-xs text-emerald-800 dark:text-emerald-300">
                Meta account connected successfully. Credentials are encrypted at rest.
              </AlertDescription>
            </Alert>
          )}

          {errorBannerText && (
            <Alert variant="destructive" className="py-2.5">
              <XCircle className="h-4 w-4" />
              <AlertDescription className="text-xs">{errorBannerText}</AlertDescription>
            </Alert>
          )}

          {connection?.errorMessage && needsReconnect && !errorBannerText && (
            <Alert variant="destructive" className="py-2.5">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">{connection.errorMessage}</AlertDescription>
            </Alert>
          )}

          <div className="p-3 rounded-lg border border-border/60 bg-muted/20 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Provider:</span>
              <span className="font-medium text-right">Meta Business / Facebook</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Ownership Scope:</span>
              <span className="font-medium text-right">AHS Internal</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Authorized User:</span>
              <span className="font-medium text-right">
                {connection?.meta?.metaUserName ?? "Not connected"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Token Expires:</span>
              <span className="font-medium text-right">
                {isConnected ? formatDateLabel(connection?.tokenExpiresAt ?? null) : "—"}
              </span>
            </div>
            {connection?.meta?.dataAccessExpiresAt && isConnected && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Data Access Expires:</span>
                <span className="font-medium text-right">
                  {formatDateLabel(connection.meta.dataAccessExpiresAt)}
                </span>
              </div>
            )}
          </div>

          {isConnected && connection?.connectedAssets && (
            <div className="p-3 rounded-lg border border-border/60 bg-background/60 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Businesses:</span>
                <span className="font-medium text-right">
                  {connection.connectedAssets.businesses.length > 0
                    ? connection.connectedAssets.businesses.map((b) => b.name).join(", ")
                    : "Direct / Unassigned"}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Facebook Pages:</span>
                <span className="font-medium text-right">
                  {connection.connectedAssets.pages.length > 0
                    ? `${connection.connectedAssets.pages.length} connected`
                    : "None selected"}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Ad Accounts:</span>
                <span className="font-medium text-right">
                  {connection.connectedAssets.adAccounts.length > 0
                    ? `${connection.connectedAssets.adAccounts.length} connected`
                    : "None selected"}
                </span>
              </div>
            </div>
          )}

          {connection?.webhookSummary && (
            <div className="p-3 rounded-lg border border-border/60 bg-muted/15 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium flex items-center gap-1.5 text-foreground">
                  <Bell className="h-3.5 w-3.5 text-primary" />
                  <span>Webhook Status</span>
                </span>
                {connection.webhookSummary.configured ? (
                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                    Configured
                  </Badge>
                ) : (
                  <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-[10px]">
                    Setup Incomplete
                  </Badge>
                )}
              </div>

              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Page Subscriptions:</span>
                <span className="font-medium text-right">
                  {connection.webhookSummary.subscribedPagesCount} /{" "}
                  {connection.webhookSummary.connectedPagesCount} subscribed
                </span>
              </div>

              {(connection.webhookSummary.subscriptionCounts.verificationFailed > 0 ||
                connection.webhookSummary.subscriptionCounts.error > 0) && (
                <div className="text-[11px] text-amber-700 dark:text-amber-400">
                  {connection.webhookSummary.subscriptionCounts.error > 0 &&
                    `${connection.webhookSummary.subscriptionCounts.error} page(s) with subscription errors. `}
                  {connection.webhookSummary.subscriptionCounts.verificationFailed > 0 &&
                    `${connection.webhookSummary.subscriptionCounts.verificationFailed} page(s) failed verification.`}
                </div>
              )}

              <div className="grid grid-cols-4 gap-1.5 pt-1 text-center">
                <div className="rounded border border-border/50 bg-background/70 px-1.5 py-1">
                  <div className="text-[10px] text-muted-foreground">Queued</div>
                  <div className="font-semibold text-foreground">
                    {connection.webhookSummary.eventCounts.queued}
                  </div>
                </div>
                <div className="rounded border border-border/50 bg-background/70 px-1.5 py-1">
                  <div className="text-[10px] text-muted-foreground">Ignored</div>
                  <div className="font-semibold text-foreground">
                    {connection.webhookSummary.eventCounts.ignored}
                  </div>
                </div>
                <div className="rounded border border-border/50 bg-background/70 px-1.5 py-1">
                  <div className="text-[10px] text-muted-foreground">Failed</div>
                  <div className="font-semibold text-foreground">
                    {connection.webhookSummary.eventCounts.failed}
                  </div>
                </div>
                <div className="rounded border border-border/50 bg-background/70 px-1.5 py-1">
                  <div className="text-[10px] text-muted-foreground">Jobs</div>
                  <div className="font-semibold text-foreground">
                    {connection.webhookSummary.pendingJobsCount}
                  </div>
                </div>
              </div>

              <div className="flex justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">Last Webhook:</span>
                <span className="font-medium text-right">
                  {formatDateTimeLabel(connection.webhookSummary.lastEventAt)}
                </span>
              </div>
            </div>
          )}

          {connection?.healthSummary && (
            <div className="p-3 rounded-lg border border-border/60 bg-muted/15 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">Integration Health</span>
                {renderHealthBadge(connection.healthSummary.healthState)}
              </div>
              <div className="flex justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">Failed Jobs:</span>
                <span
                  className={`font-medium ${
                    connection.healthSummary.failedJobsCount > 0
                      ? "text-destructive"
                      : "text-foreground"
                  }`}
                >
                  {connection.healthSummary.failedJobsCount}
                </span>
              </div>
              {connection.healthSummary.failedLeadsCount > 0 && (
                <div className="flex justify-between gap-2 text-[11px]">
                  <span className="text-muted-foreground">Failed Leads:</span>
                  <span className="font-medium text-amber-700 dark:text-amber-400">
                    {connection.healthSummary.failedLeadsCount}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">Last Sync:</span>
                <span className="font-medium text-right">
                  {formatDateTimeLabel(connection.healthSummary.lastSyncAt)}
                </span>
              </div>
            </div>
          )}

          {canManage ? (
            <div className="space-y-2">
              <Link href="/advertising/integrations/meta" className="block">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="w-full text-xs justify-between"
                >
                  <span>Manage Integration</span>
                  <Settings2 className="h-3.5 w-3.5" />
                </Button>
              </Link>

              <div className="flex items-center gap-2">
              <a href="/api/integrations/meta/connect" className="flex-1">
                <Button
                  variant={isConnected ? "outline" : "default"}
                  size="sm"
                  className="w-full text-xs justify-between"
                >
                  <span>
                    {isConnected
                      ? "Reconnect Meta"
                      : needsReconnect
                        ? "Reconnect Meta"
                        : "Connect Meta"}
                  </span>
                  {isConnected || needsReconnect ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" />
                  )}
                </Button>
              </a>

              {(isConnected || needsReconnect) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs text-destructive hover:text-destructive shrink-0"
                  onClick={() => {
                    setDisconnectError(null);
                    setDisconnectOpen(true);
                  }}
                  aria-label="Disconnect Meta"
                >
                  <Unlink className="h-3.5 w-3.5" />
                </Button>
              )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Link href="/advertising/integrations/meta" className="block">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full text-xs justify-between"
                >
                  <span>View Integration Health</span>
                  <Settings2 className="h-3.5 w-3.5" />
                </Button>
              </Link>
              <p className="text-[11px] text-muted-foreground">
                Requires <code className="font-mono">advertising:manage</code> permission to connect or modify assets.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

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
