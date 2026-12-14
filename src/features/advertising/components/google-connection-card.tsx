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
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Unlink,
  XCircle,
} from "lucide-react";

const GOOGLE_TOKEN_EXPIRY_BUFFER_SECONDS = 5 * 60;

export interface GoogleConnectionCardData {
  id: string;
  name: string;
  status: "connected" | "disconnected" | "expired" | "error";
  tokenExpiresAt: Date | string | null;
  errorMessage: string | null;
  connectedByName: string | null;
  google: {
    mccCustomerId: string;
    mccDescriptiveName?: string | null;
    mccVerifiedAt?: number | null;
    mccVerificationError?: string | null;
    googleUserEmail: string | null;
    grantedScopes: string[];
    hasRefreshToken: boolean;
    lastTokenRefreshAt: number | null;
    lastHealthCheckAt: number | null;
  } | null;
  connectedGoogleAccounts?: {
    mccCustomerId: string | null;
    mccDescriptiveName: string | null;
    mccVerifiedAt: number | null;
    accounts: Array<{
      id: string;
      externalAccountId: string;
      name: string;
      currency: string;
    }>;
  } | null;
}

interface GoogleConnectionCardProps {
  connection: GoogleConnectionCardData | null;
  canManage: boolean;
  oauthStatus: "connected" | "error" | null;
  oauthReason: string | null;
}

const GOOGLE_ERROR_REASON_MESSAGES: Record<string, string> = {
  GOOGLE_OAUTH_DENIED:
    "Google authorization was cancelled or denied. Try connecting again when ready.",
  GOOGLE_STATE_EXPIRED:
    "Your Google OAuth session expired before completion. Start the connection again.",
  GOOGLE_STATE_REPLAY:
    "That Google authorization link was already used. Start a fresh connection.",
  GOOGLE_STATE_MISSING:
    "OAuth session state was missing. Please initiate the connection from CRM.",
  GOOGLE_STATE_INVALID:
    "OAuth session cookie could not be verified. Please restart the connection.",
  GOOGLE_STATE_MISMATCH:
    "OAuth session verification failed. Please restart the connection.",
  GOOGLE_STATE_USER_MISMATCH:
    "This OAuth callback belongs to a different CRM user session.",
  GOOGLE_STATE_SCOPE_MISMATCH:
    "OAuth session scope did not match the requested Google connection.",
  GOOGLE_CODE_MISSING:
    "Google did not return an authorization code. Please try connecting again.",
  GOOGLE_PERMISSIONS_MISSING:
    "Google Ads API access (adwords scope) was not granted. Please approve Google Ads access on the consent screen.",
  GOOGLE_REFRESH_TOKEN_MISSING:
    "Google did not issue an offline refresh token. Revoke prior app access in your Google Account security settings and reconnect.",
  GOOGLE_TOKEN_INVALID:
    "Google token audience verification failed. Check your Google OAuth client configuration.",
  GOOGLE_CONSENT_REVOKED:
    "Google authorization was revoked or expired. Reconnect Google Ads to restore API access.",
  GOOGLE_CONFIG_ERROR:
    "Google OAuth server credentials are not configured yet.",
  GOOGLE_OAUTH_TIMEOUT:
    "Timed out reaching Google OAuth servers. Please try again.",
  GOOGLE_OAUTH_UNAVAILABLE:
    "Google OAuth servers are temporarily unavailable. Please try again shortly.",
};

function GoogleAdsLogoMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.2 17.5 10.1 6.2a2.1 2.1 0 0 1 3.7 2l-5.9 11.3a2.1 2.1 0 1 1-3.7-2Z"
        fill="#FBBC05"
      />
      <path
        d="M19.8 17.5 13.9 6.2a2.1 2.1 0 0 0-3.7 2l5.9 11.3a2.1 2.1 0 1 0 3.7-2Z"
        fill="#4285F4"
      />
      <circle cx="6" cy="18.3" r="2.2" fill="#34A853" />
    </svg>
  );
}

function formatMccId(mccId: string | null | undefined): string {
  if (!mccId) return "—";
  const digits = mccId.replace(/\D/g, "");
  if (digits.length !== 10) return mccId;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function formatDateTime(value: Date | string | number | null | undefined): string {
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

function formatTokenCountdown(
  expiresAt: Date | string | null | undefined,
  hasRefreshToken: boolean
): { label: string; isExpiringSoon: boolean } {
  if (!expiresAt) {
    return { label: "—", isExpiringSoon: false };
  }
  const expiresMs = new Date(expiresAt).getTime();
  if (Number.isNaN(expiresMs)) {
    return { label: "—", isExpiringSoon: false };
  }
  const secondsRemaining = Math.floor((expiresMs - Date.now()) / 1000);
  if (secondsRemaining <= 0) {
    return {
      label: hasRefreshToken ? "Auto-refresh due" : "Expired",
      isExpiringSoon: true,
    };
  }
  const isExpiringSoon = secondsRemaining <= GOOGLE_TOKEN_EXPIRY_BUFFER_SECONDS;
  if (secondsRemaining >= 3600) {
    const hours = Math.floor(secondsRemaining / 3600);
    return { label: `${hours}h remaining`, isExpiringSoon };
  }
  const minutes = Math.max(1, Math.floor(secondsRemaining / 60));
  return { label: `${minutes}m remaining`, isExpiringSoon };
}

export function GoogleConnectionCard({
  connection,
  canManage,
  oauthStatus,
  oauthReason,
}: GoogleConnectionCardProps) {
  const router = useRouter();
  const [isRefreshingToken, setIsRefreshingToken] = React.useState(false);
  const [isDisconnecting, setIsDisconnecting] = React.useState(false);
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [actionMessage, setActionMessage] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const status = connection?.status ?? "disconnected";
  const isConnected = status === "connected";
  const needsReconnect = status === "expired" || status === "error";
  const hasRefreshToken = Boolean(connection?.google?.hasRefreshToken);
  const hasAdwordsScope = Boolean(
    connection?.google?.grantedScopes.includes("https://www.googleapis.com/auth/adwords")
  );

  const tokenStatus = isConnected
    ? formatTokenCountdown(connection?.tokenExpiresAt, hasRefreshToken)
    : { label: "—", isExpiringSoon: false };

  const errorBannerText =
    oauthStatus === "error"
      ? GOOGLE_ERROR_REASON_MESSAGES[oauthReason ?? ""] ??
        "Unable to complete Google authorization. Please try connecting again."
      : null;

  const selectedAccountsCount = connection?.connectedGoogleAccounts?.accounts.length ?? 0;
  const isMccVerified = Boolean(connection?.google?.mccVerifiedAt);

  const accountLabel = !isConnected && !needsReconnect
    ? "Not connected"
    : connection?.google?.googleUserEmail ?? "Authorized Google Account";

  async function handleRefreshToken() {
    setIsRefreshingToken(true);
    setActionMessage(null);

    try {
      const response = await fetch("/api/integrations/google/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!response.ok || !payload?.status) {
        setActionMessage({
          type: "error",
          text:
            payload?.message ??
            "Could not refresh the Google access token. Try reconnecting Google Ads.",
        });
        router.refresh();
        return;
      }

      setActionMessage({
        type: "success",
        text: "Access token refreshed successfully.",
      });
      router.refresh();
    } catch {
      setActionMessage({
        type: "error",
        text: "Network error while refreshing the Google access token. Try again.",
      });
    } finally {
      setIsRefreshingToken(false);
    }
  }

  async function handleDisconnect() {
    setIsDisconnecting(true);
    setActionMessage(null);

    try {
      const response = await fetch("/api/integrations/google/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!response.ok || !payload?.status) {
        setActionMessage({
          type: "error",
          text: payload?.message ?? "Failed to disconnect Google Ads integration.",
        });
        return;
      }

      setDisconnectOpen(false);
      setActionMessage({
        type: "success",
        text: "Google Ads disconnected and stored tokens cleared.",
      });
      router.refresh();
    } catch {
      setActionMessage({
        type: "error",
        text: "Network error while disconnecting Google Ads. Please try again.",
      });
    } finally {
      setIsDisconnecting(false);
    }
  }

  return (
    <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="h-10 w-10 rounded-lg bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/50 flex items-center justify-center">
            <GoogleAdsLogoMark />
          </div>

          <div className="flex items-center gap-1.5">
            {isConnected && !tokenStatus.isExpiringSoon ? (
              <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[11px] gap-1">
                <CheckCircle2 className="h-3 w-3" />
                <span>Connected</span>
              </Badge>
            ) : isConnected && tokenStatus.isExpiringSoon ? (
              <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px] gap-1">
                <RefreshCw className="h-3 w-3" />
                <span>Refresh Due</span>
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

        <CardTitle className="text-base font-semibold">Google Ads MCC</CardTitle>
        <CardDescription className="text-xs leading-relaxed">
          Connect AHS Google Ads Manager Account (MCC) to authorize API access and lead form sync.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-0 space-y-4">
        {oauthStatus === "connected" && (
          <Alert className="border-emerald-500/40 bg-emerald-500/10 py-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <AlertDescription className="text-xs text-emerald-800 dark:text-emerald-300">
              Google Ads account connected successfully.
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

        {actionMessage && (
          <Alert
            variant={actionMessage.type === "error" ? "destructive" : "default"}
            className={
              actionMessage.type === "success"
                ? "border-emerald-500/40 bg-emerald-500/10 py-2"
                : "py-2"
            }
          >
            {actionMessage.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <XCircle className="h-4 w-4" />
            )}
            <AlertDescription
              className={
                actionMessage.type === "success"
                  ? "text-xs text-emerald-800 dark:text-emerald-300"
                  : "text-xs"
              }
            >
              {actionMessage.text}
            </AlertDescription>
          </Alert>
        )}

        <dl className="rounded-lg border border-border/70 bg-muted/20 divide-y divide-border/60 text-xs">
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Account</dt>
            <dd
              className="font-medium text-foreground text-right truncate max-w-[190px]"
              title={accountLabel}
            >
              {accountLabel}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">MCC ID</dt>
            <dd className="font-medium tabular-nums text-foreground flex items-center gap-1.5">
              <span>
                {isConnected || needsReconnect
                  ? formatMccId(connection?.google?.mccCustomerId)
                  : "—"}
              </span>
              {isConnected && isMccVerified && (
                <Badge
                  variant="outline"
                  className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[10px] px-1.5 py-0"
                >
                  Verified
                </Badge>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Child Accounts</dt>
            <dd className="font-medium tabular-nums text-foreground">
              {isConnected ? `${selectedAccountsCount} selected` : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Token Health</dt>
            <dd className="font-medium tabular-nums text-foreground flex items-center gap-1.5">
              {isConnected ? (
                <>
                  <span>{tokenStatus.label}</span>
                  {hasRefreshToken && (
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                      Auto-refresh
                    </Badge>
                  )}
                </>
              ) : needsReconnect ? (
                <span className="text-destructive">Reauthorization required</span>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Ads API Scope</dt>
            <dd className="font-medium text-foreground">
              {isConnected ? (
                hasAdwordsScope ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Granted</span>
                  </span>
                ) : (
                  <span className="text-destructive">Missing</span>
                )
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">Last Refreshed</dt>
            <dd className="font-medium text-foreground text-right">
              {isConnected
                ? formatDateTime(connection?.google?.lastTokenRefreshAt ?? connection?.tokenExpiresAt)
                : "—"}
            </dd>
          </div>
        </dl>

        <div className="space-y-2 pt-1">
          {isConnected ? (
            <div className="space-y-2">
              <Link href="/advertising/integrations/google" className="block">
                <Button
                  type="button"
                  variant={canManage ? "default" : "outline"}
                  size="sm"
                  className="w-full text-xs justify-between"
                >
                  <span>{canManage ? "Manage Accounts" : "View Accounts"}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
              {canManage ? (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1 text-xs gap-1.5"
                    onClick={handleRefreshToken}
                    disabled={isRefreshingToken || isDisconnecting}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isRefreshingToken ? "animate-spin" : ""}`}
                    />
                    <span>{isRefreshingToken ? "Refreshing..." : "Refresh token"}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => setDisconnectOpen(true)}
                    disabled={isRefreshingToken || isDisconnecting}
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    <span>Disconnect</span>
                  </Button>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Requires <code className="font-mono">advertising:manage</code> to manage tokens and child accounts.
                </p>
              )}
            </div>
          ) : canManage ? (
            <div className="flex items-center gap-2">
              <a href="/api/integrations/google/connect" className="flex-1">
                <Button type="button" size="sm" className="w-full text-xs justify-between">
                  <span>{needsReconnect ? "Reconnect Google" : "Connect Google"}</span>
                  {needsReconnect ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" />
                  )}
                </Button>
              </a>
              {needsReconnect && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs gap-1.5 text-destructive hover:text-destructive"
                  onClick={() => setDisconnectOpen(true)}
                  disabled={isDisconnecting}
                >
                  <Unlink className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </Button>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Requires <code className="font-mono">advertising:manage</code> to connect.
            </p>
          )}
        </div>
      </CardContent>

      <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect Google Ads?</DialogTitle>
            <DialogDescription>
              This revokes stored OAuth access and refresh tokens for the AHS Google Ads MCC
              connection. Automated Google Ads sync will pause until you reconnect.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDisconnectOpen(false)}
              disabled={isDisconnecting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDisconnect}
              disabled={isDisconnecting}
            >
              {isDisconnecting ? "Disconnecting..." : "Disconnect Google"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
