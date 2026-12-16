"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  Webhook,
} from "lucide-react";
import { getGoogleWebhookStatusAction } from "../actions/advertising.actions";
import type { GoogleWebhookStatusDto } from "../services/google-webhook.service";

interface GoogleWebhookStatusCardProps {
  initialStatus: GoogleWebhookStatusDto;
}

const subscribeNoop = () => () => {};

function formatEventTimestamp(value: Date | string | null): string {
  if (!value) return "No events yet";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "No events yet";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function GoogleWebhookStatusCard({ initialStatus }: GoogleWebhookStatusCardProps) {
  const [status, setStatus] = React.useState<GoogleWebhookStatusDto>(initialStatus);
  const [copied, setCopied] = React.useState(false);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [refreshError, setRefreshError] = React.useState<string | null>(null);

  const origin = React.useSyncExternalStore(
    subscribeNoop,
    () => window.location.origin,
    () => ""
  );
  const endpointUrl = origin
    ? `${origin}${status.endpointPath}`
    : status.endpointPath;

  const handleCopyEndpoint = React.useCallback(async () => {
    try {
      await navigator.clipboard.writeText(endpointUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setRefreshError("Could not copy URL to clipboard. Please copy it manually.");
    }
  }, [endpointUrl]);

  const handleRefresh = React.useCallback(async () => {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      const nextStatus = await getGoogleWebhookStatusAction();
      setStatus(nextStatus);
    } catch (err) {
      setRefreshError(
        err instanceof Error
          ? err.message
          : "Failed to refresh Google webhook status. Please try again."
      );
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const { eventCounts, pendingJobsCount, lastEventAt } = status.summary;

  return (
    <Card className="border-border/80">
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Webhook className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-sm font-semibold">
                Google Lead Form Webhook
              </CardTitle>
              {status.configured ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Configured</span>
                </Badge>
              ) : (
                <Badge variant="secondary" className="text-[10px] gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  <span>Not configured</span>
                </Badge>
              )}
            </div>
            <CardDescription className="text-xs">
              Configure this endpoint URL and your server secret in Google Ads Lead Form Asset webhook settings.
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="text-xs gap-1.5 self-start sm:self-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>{isRefreshing ? "Refreshing..." : "Refresh"}</span>
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!status.configured && (
          <Alert>
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">
              Set <code className="font-mono text-[11px]">GOOGLE_WEBHOOK_SECRETS</code> in your server environment and configure the matching{" "}
              <code className="font-mono text-[11px]">google_key</code> on your Google Ads Lead Form assets.
            </AlertDescription>
          </Alert>
        )}

        {refreshError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">{refreshError}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/20 px-3 py-2">
          <div className="min-w-0 space-y-0.5">
            <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
              Webhook Endpoint (POST)
            </p>
            <p className="font-mono text-xs truncate" title={endpointUrl}>
              {endpointUrl}
            </p>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleCopyEndpoint}
            className="text-xs gap-1.5 shrink-0 self-start sm:self-auto"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy URL</span>
              </>
            )}
          </Button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Queued</p>
            <p className="text-base font-semibold tabular-nums">{eventCounts.queued}</p>
          </div>
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Processed</p>
            <p className="text-base font-semibold tabular-nums">{eventCounts.processed}</p>
          </div>
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Ignored (Test)</p>
            <p className="text-base font-semibold tabular-nums">{eventCounts.ignored}</p>
          </div>
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Failed</p>
            <p className="text-base font-semibold tabular-nums">{eventCounts.failed}</p>
          </div>
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Pending Jobs</p>
            <p className="text-base font-semibold tabular-nums">{pendingJobsCount}</p>
          </div>
          <div className="rounded-md border border-border/70 bg-background px-3 py-2">
            <p className="text-[11px] text-muted-foreground">Last Event</p>
            <p className="text-xs font-medium mt-1 truncate" title={formatEventTimestamp(lastEventAt)}>
              {formatEventTimestamp(lastEventAt)}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
