"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Settings2,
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
    isMock?: boolean;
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
  META_GRAPH_API_RATE_LIMITED:
    "Meta Graph API rate limit was reached during authorization. Any existing connection was preserved; please wait a few minutes and try again.",
  META_GRAPH_API_TRANSIENT_ERROR:
    "Meta Graph API returned a temporary error during authorization. Please try again shortly.",
  META_GRAPH_API_ERROR:
    "Meta Graph API rejected the authorization request. Please try connecting again.",
  META_GRAPH_API_TIMEOUT: "Timed out reaching Meta Graph API. Please try again.",
};

function MetaLogoMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 10.5c-1.8-2.7-3.6-4-5.5-4C3.8 6.5 2 8.7 2 11.7c0 2.9 1.6 5.3 4.1 5.3 2 0 3.5-1.5 5.9-5.5 2.4 4 3.9 5.5 5.9 5.5 2.5 0 4.1-2.4 4.1-5.3 0-3-1.8-5.2-4.5-5.2-1.9 0-3.7 1.3-5.5 4Z" />
    </svg>
  );
}

function formatSyncTimestamp(value: Date | string | number | null | undefined): string {
  if (!value) return "Never";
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
  const status = connection?.status ?? "disconnected";
  const isConnected = status === "connected";
  const needsReconnect = status === "expired" || status === "error";

  const errorBannerText =
    oauthStatus === "error"
      ? ERROR_REASON_MESSAGES[oauthReason ?? ""] ??
        "Unable to complete Meta authorization. Please try connecting again."
      : null;

  const businessLabel = !isConnected
    ? "Not connected"
    : connection?.connectedAssets?.businesses.length
      ? connection.connectedAssets.businesses.map((b) => b.name).join(", ")
      : connection?.meta?.metaUserName ?? "Direct / Unassigned";

  const pagesCount = connection?.connectedAssets?.pages.length ?? 0;
  const adAccountsCount = connection?.connectedAssets?.adAccounts.length ?? 0;
  const healthState: MetaHealthSummaryData["healthState"] =
    connection?.healthSummary?.healthState ??
    (status === "expired"
      ? "expired"
      : status === "error"
        ? "error"
        : isConnected
          ? "healthy"
          : "disconnected");

  return (
    <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="h-10 w-10 rounded-lg bg-blue-50 text-blue-600 border border-blue-200/70 flex items-center justify-center">
            <MetaLogoMark />
          </div>

          <div className="flex items-center gap-1.5">
            {connection?.meta?.isMock && (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[10px]"
              >
                Mock Environment
              </Badge>
            )}
            {isConnected ? (
            <Badge className="bg-emerald-500/15 text-emerald-700 border-emerald-500/30 text-[11px] gap-1">
              <CheckCircle2 className="h-3 w-3" />
              <span>Connected</span>
            </Badge>
          ) : needsReconnect ? (
            <Badge variant="destructive" className="text-[11px] gap-1">
              <AlertTriangle className="h-3 w-3" />
              <span>{status === "expired" ? "Expired" : "Error"}</span>
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-[11px]">
              Disconnected
            </Badge>
          )}
          </div>
        </div>

        <CardTitle className="text-base font-semibold">Meta Lead Ads</CardTitle>
        <CardDescription className="text-xs leading-relaxed">
          Sync Meta Business Pages, Ad Accounts, and instant lead forms into AHS CRM.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-0 space-y-4">
        {oauthStatus === "connected" && (
          <Alert className="border-emerald-500/40 bg-emerald-500/10 py-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <AlertDescription className="text-xs text-emerald-800">
              Meta account connected successfully.
            </AlertDescription>
          </Alert>
        )}

        {errorBannerText && (
          <Alert variant="destructive" className="py-2">
            <XCircle className="h-4 w-4" />
            <AlertDescription className="text-xs">{errorBannerText}</AlertDescription>
          </Alert>
        )}

        {connection?.errorMessage && needsReconnect && !errorBannerText && (
          <Alert variant="destructive" className="py-2">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">{connection.errorMessage}</AlertDescription>
          </Alert>
        )}

        <dl className="rounded-lg border border-border/70 bg-muted/20 divide-y divide-border/60 text-xs">
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Business</dt>
            <dd className="font-medium text-foreground text-right truncate max-w-[180px]" title={businessLabel}>
              {businessLabel}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Health</dt>
            <dd>{renderHealthBadge(healthState)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Selected Pages</dt>
            <dd className="font-medium tabular-nums text-foreground">
              {isConnected ? pagesCount : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Selected Ad Accounts</dt>
            <dd className="font-medium tabular-nums text-foreground">
              {isConnected ? adAccountsCount : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Last Sync</dt>
            <dd className="font-medium text-foreground text-right">
              {isConnected ? formatSyncTimestamp(connection?.healthSummary?.lastSyncAt) : "—"}
            </dd>
          </div>
        </dl>

        <div className="space-y-2 pt-1">
          {isConnected ? (
            <Link href="/advertising/integrations/meta" className="block">
              <Button
                type="button"
                variant={canManage ? "default" : "outline"}
                size="sm"
                className="w-full text-xs justify-between"
              >
                <span>{canManage ? "Manage Integration" : "View Integration"}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          ) : canManage ? (
            <div className="flex items-center gap-2">
              <a href="/api/integrations/meta/connect" className="flex-1">
                <Button type="button" size="sm" className="w-full text-xs justify-between">
                  <span>{needsReconnect ? "Reconnect Meta" : "Connect Meta"}</span>
                  {needsReconnect ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" />
                  )}
                </Button>
              </a>
              {needsReconnect && (
                <Link href="/advertising/integrations/meta">
                  <Button type="button" variant="outline" size="sm" className="text-xs gap-1.5">
                    <Settings2 className="h-3.5 w-3.5" />
                    <span>Manage</span>
                  </Button>
                </Link>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <Link href="/advertising/integrations/meta" className="block">
                <Button type="button" variant="outline" size="sm" className="w-full text-xs justify-between">
                  <span>View Integration</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
              <p className="text-[11px] text-muted-foreground">
                Requires <code className="font-mono">advertising:manage</code> to connect.
              </p>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
