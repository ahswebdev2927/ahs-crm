"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Building2,
  Clock,
  ExternalLink,
  Inbox,
  RefreshCw,
  ShieldAlert,
  Unlink,
} from "lucide-react";
import type {
  GoogleConnectionHealthSnapshot,
  GoogleHealthState,
} from "../services/google-oauth.service";
import type { GoogleWebhookStatusDto } from "../services/google-webhook.service";
import {
  formatGoogleDateTime,
  formatGoogleTokenCountdown,
  getGoogleErrorOriginBadgeMeta,
  type GoogleWorkspaceTab,
} from "../utils/google-ui";

interface GoogleHealthOverviewPanelProps {
  health: GoogleConnectionHealthSnapshot;
  webhookStatus: GoogleWebhookStatusDto;
  canManage: boolean;
  onActionTriggered: () => Promise<void>;
  onSelectTab?: (tab: GoogleWorkspaceTab) => void;
}

function formatMccIdForDisplay(raw: string | null | undefined): string {
  if (!raw) return "Not configured";
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

function getHealthBadge(state: GoogleHealthState) {
  switch (state) {
    case "healthy":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-xs">
          Healthy
        </Badge>
      );
    case "expiring_soon":
      return (
        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-xs">
          Expiring Soon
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

export function GoogleHealthOverviewPanel({
  health,
  webhookStatus,
  canManage,
  onActionTriggered,
  onSelectTab,
}: GoogleHealthOverviewPanelProps) {
  const router = useRouter();
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [isRefreshingToken, setIsRefreshingToken] = React.useState(false);
  const [isDisconnecting, setIsDisconnecting] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const isConnected = health.status === "connected";
  const needsReconnect =
    health.status === "expired" ||
    health.status === "error" ||
    health.requiresReauthorization;
  const activeJobs = health.jobs.pending + health.jobs.running + health.jobs.retrying;
  const errorMeta =
    health.errorOrigin || health.errorMessage
      ? getGoogleErrorOriginBadgeMeta(health.errorOrigin, health.errorCategory)
      : null;

  async function handleRefreshToken() {
    setIsRefreshingToken(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownershipType: "ahs" }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to refresh Google OAuth token.",
        });
        return;
      }

      setFeedback({
        type: "success",
        message: payload.message ?? "Google OAuth access token refreshed.",
      });
      await onActionTriggered();
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while refreshing Google OAuth token.",
      });
    } finally {
      setIsRefreshingToken(false);
    }
  }

  async function handleDisconnect() {
    setIsDisconnecting(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownershipType: "ahs" }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to disconnect Google Ads.",
        });
        setDisconnectOpen(false);
        return;
      }

      setDisconnectOpen(false);
      await onActionTriggered();
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while disconnecting Google Ads.",
      });
      setDisconnectOpen(false);
    } finally {
      setIsDisconnecting(false);
    }
  }

  return (
    <div className="space-y-4">
      {feedback && (
        <Alert variant={feedback.type === "error" ? "destructive" : "default"}>
          <AlertDescription className="text-xs">{feedback.message}</AlertDescription>
        </Alert>
      )}

      {errorMeta && (health.errorMessage || needsReconnect) && (
        <Alert variant={errorMeta.severity === "destructive" ? "destructive" : "default"}>
          <ShieldAlert className="h-4 w-4" />
          <AlertDescription className="text-xs space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="text-[10px]">
                {errorMeta.originLabel}
              </Badge>
              <Badge variant="secondary" className="text-[10px]">
                {errorMeta.categoryLabel}
              </Badge>
            </div>
            {health.errorMessage && <p className="font-medium">{health.errorMessage}</p>}
            <p className="text-muted-foreground">{errorMeta.remediationHint}</p>
          </AlertDescription>
        </Alert>
      )}

      {health.healthState === "rate_limited" && health.rateLimitResetAt && (
        <Alert>
          <Clock className="h-4 w-4" />
          <AlertDescription className="text-xs">
            Google Ads API rate-limit cooldown active until{" "}
            <span className="font-medium">{formatGoogleDateTime(health.rateLimitResetAt)}</span>.
            Retrying jobs will resume automatically.
          </AlertDescription>
        </Alert>
      )}

      {health.accounts.inaccessibleCount > 0 && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs flex flex-wrap items-center justify-between gap-2">
            <span>
              {health.accounts.inaccessibleCount} selected child account(s) reported accessibility errors during the latest check.
            </span>
            {onSelectTab && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => onSelectTab("accounts")}
              >
                Inspect Child Accounts
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Connection & MCC Health Card */}
      <Card className="border-border/80 shadow-2xs">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-base font-semibold">
                  Google Ads MCC Connection
                </CardTitle>
                {getHealthBadge(health.healthState)}
              </div>
              <CardDescription className="text-xs">
                OAuth 2.0 credentials, Manager Account (MCC) hierarchy access, and token refresh lifecycle.
              </CardDescription>
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                {isConnected && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs gap-1.5"
                    disabled={isRefreshingToken}
                    onClick={handleRefreshToken}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isRefreshingToken ? "animate-spin" : ""}`}
                    />
                    <span>{isRefreshingToken ? "Refreshing..." : "Refresh Token"}</span>
                  </Button>
                )}

                <a href="/api/integrations/google/connect">
                  <Button
                    type="button"
                    variant={needsReconnect || !isConnected ? "default" : "outline"}
                    size="sm"
                    className="text-xs gap-1.5"
                  >
                    <span>
                      {!isConnected && !needsReconnect
                        ? "Connect Google"
                        : "Reconnect Google"}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                </a>

                {health.connectionId && health.status !== "disconnected" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => setDisconnectOpen(true)}
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    <span>Disconnect</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="pt-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="rounded-md border border-border/80 bg-muted/20 p-3 space-y-1">
              <p className="text-muted-foreground">Authorized Google User</p>
              <p className="font-medium truncate" title={health.googleUserEmail ?? ""}>
                {health.googleUserEmail ?? "Not connected"}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Refresh token: {health.hasRefreshToken ? "Stored" : "Missing"}
              </p>
            </div>

            <div className="rounded-md border border-border/80 bg-muted/20 p-3 space-y-1">
              <p className="text-muted-foreground">Manager Account (MCC)</p>
              <p className="font-medium font-mono">
                {formatMccIdForDisplay(health.mccCustomerId)}
              </p>
              <p className="text-[11px] text-muted-foreground truncate" title={health.mccDescriptiveName ?? ""}>
                {health.mccDescriptiveName ?? (health.mccVerifiedAt ? "Verified" : "Unverified")}
              </p>
            </div>

            <div className="rounded-md border border-border/80 bg-muted/20 p-3 space-y-1">
              <p className="text-muted-foreground">Access Token Expiry</p>
              <p className="font-medium">
                {formatGoogleTokenCountdown(health.expiresInSeconds)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Last refresh: {formatGoogleDateTime(health.lastTokenRefreshAt)}
              </p>
            </div>

            <div className="rounded-md border border-border/80 bg-muted/20 p-3 space-y-1">
              <p className="text-muted-foreground">Health Check</p>
              <p className="font-medium">{formatGoogleDateTime(health.lastHealthCheckAt)}</p>
              <p className="text-[11px] text-muted-foreground">
                Scopes: {health.grantedScopes.length} granted
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Pipeline & Operational KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="border-border/80 shadow-2xs">
          <CardContent className="p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Child Ad Accounts</span>
              <Building2 className="h-3.5 w-3.5" />
            </div>
            <p className="text-xl font-semibold tabular-nums">
              {health.accounts.accessibleCount}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                / {health.accounts.selectedCount} selected
              </span>
            </p>
            {onSelectTab && (
              <button
                type="button"
                onClick={() => onSelectTab("accounts")}
                className="text-[11px] text-primary hover:underline inline-flex items-center gap-1"
              >
                <span>Manage child accounts</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardContent className="p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Webhook Delivery</span>
              <Bell className="h-3.5 w-3.5" />
            </div>
            <p className="text-xl font-semibold tabular-nums">
              {webhookStatus.configured ? "Active" : "Not Configured"}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {health.webhook.totalEvents} received · {health.webhook.failedEvents} failed
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardContent className="p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Google Lead Intake</span>
              <Inbox className="h-3.5 w-3.5" />
            </div>
            <p className="text-xl font-semibold tabular-nums">
              {health.leads.processed}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                / {health.leads.total} staged
              </span>
            </p>
            <p className="text-[11px] text-muted-foreground">
              {health.leads.duplicate} dup · {health.leads.failed + health.leads.quarantined} failed
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardContent className="p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Background Jobs</span>
              <Activity className="h-3.5 w-3.5" />
            </div>
            <p className="text-xl font-semibold tabular-nums">
              {activeJobs}
              <span className="text-xs font-normal text-muted-foreground"> active</span>
            </p>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{health.jobs.failed} failed</span>
              {onSelectTab && (
                <button
                  type="button"
                  onClick={() => onSelectTab("activity")}
                  className="text-primary hover:underline inline-flex items-center gap-1"
                >
                  <span>View activity</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Sales Manager / Quick Links */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/10 px-4 py-2.5 text-xs">
        <span className="text-muted-foreground">
          Inspect Google Ads campaign assignments and incoming lead attribution across the CRM.
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/advertising/campaigns?platform=google"
            className="text-primary hover:underline inline-flex items-center gap-1 font-medium"
          >
            <span>Google Campaigns</span>
            <ArrowRight className="h-3 w-3" />
          </Link>
          <Link
            href="/advertising/incoming?platform=GOOGLE"
            className="text-primary hover:underline inline-flex items-center gap-1 font-medium"
          >
            <span>Incoming Google Leads</span>
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {/* Disconnect Confirmation Dialog */}
      <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-base">Disconnect Google Ads?</DialogTitle>
            <DialogDescription className="text-xs">
              This revokes stored OAuth tokens and pauses metadata sync, lead retrieval, and scheduled reconciliation. Existing CRM leads and campaign history are preserved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={isDisconnecting}
              onClick={() => setDisconnectOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="text-xs"
              disabled={isDisconnecting}
              onClick={handleDisconnect}
            >
              {isDisconnecting ? "Disconnecting..." : "Disconnect Google"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
