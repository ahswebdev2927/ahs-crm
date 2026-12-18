"use client";

import * as React from "react";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CheckCircle2, FolderSync, RefreshCw, RotateCcw, XCircle } from "lucide-react";
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import { formatGoogleDateTime } from "../utils/google-ui";

interface GoogleSyncReconcilePanelProps {
  health: GoogleConnectionHealthSnapshot;
  canManage: boolean;
  onActionTriggered: () => Promise<void>;
}

function StatusPill({ status }: { status: string | null }) {
  if (!status) {
    return (
      <Badge variant="secondary" className="text-[10px]">
        Never run
      </Badge>
    );
  }
  const normalized = status.toLowerCase();
  if (normalized === "completed") {
    return (
      <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
        Completed
      </Badge>
    );
  }
  if (normalized === "failed") {
    return (
      <Badge variant="destructive" className="text-[10px]">
        Failed
      </Badge>
    );
  }
  if (normalized === "running" || normalized === "pending") {
    return (
      <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30 text-[10px]">
        {normalized === "running" ? "Running" : "Queued"}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      {status}
    </Badge>
  );
}

export function GoogleSyncReconcilePanel({
  health,
  canManage,
  onActionTriggered,
}: GoogleSyncReconcilePanelProps) {
  const [lookbackHours, setLookbackHours] = React.useState<"24" | "72" | "168">("24");
  const [confirmReconcileOpen, setConfirmReconcileOpen] = React.useState(false);
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [isReconciling, setIsReconciling] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "info" | "error";
    message: string;
  } | null>(null);

  const isConnected = health.status === "connected";
  const isReconcileActive =
    health.sync.lastReconciliationStatus === "running" ||
    health.sync.lastReconciliationStatus === "pending";

  async function handleManualSync() {
    setIsSyncing(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: {
          summary?: {
            campaignsUpserted?: number;
            adGroupsUpserted?: number;
            adsUpserted?: number;
            leadFormsUpserted?: number;
          };
        };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to synchronize Google Ads metadata.",
        });
        return;
      }

      const s = payload.data?.summary;
      setFeedback({
        type: "success",
        message: s
          ? `Synced ${s.campaignsUpserted ?? 0} campaigns, ${s.adGroupsUpserted ?? 0} ad groups, ${s.adsUpserted ?? 0} ads, and ${s.leadFormsUpserted ?? 0} lead forms.`
          : payload.message ?? "Google Ads metadata synchronized.",
      });
      await onActionTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while synchronizing Google Ads metadata.",
      });
    } finally {
      setIsSyncing(false);
    }
  }

  async function handleConfirmReconcile() {
    setIsReconciling(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/google/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownershipType: "ahs",
          lookbackHours: Number(lookbackHours),
          runImmediately: true,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: {
          alreadyQueued?: boolean;
          executed?: boolean;
          summary?: {
            accountBackfill?: {
              leadsNewlyStaged?: number;
            };
            postBackfillProcessing?: {
              processed?: number;
            };
          };
        };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to trigger Google lead reconciliation.",
        });
        setConfirmReconcileOpen(false);
        return;
      }

      setConfirmReconcileOpen(false);
      const summary = payload.data?.summary;
      const staged = summary?.accountBackfill?.leadsNewlyStaged ?? 0;
      const processed = summary?.postBackfillProcessing?.processed ?? 0;

      setFeedback({
        type: payload.data?.alreadyQueued ? "info" : "success",
        message: payload.data?.alreadyQueued
          ? "A Google reconciliation job is already queued or running."
          : payload.data?.executed && summary
            ? `Reconciliation completed: ${staged} new submission(s) staged, ${processed} lead(s) processed.`
            : payload.message ?? "Google reconciliation job queued.",
      });
      await onActionTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while triggering Google lead reconciliation.",
      });
      setConfirmReconcileOpen(false);
    } finally {
      setIsReconciling(false);
    }
  }

  return (
    <Card className="border-border/80 shadow-2xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">
          Manual Synchronization &amp; Lead Reconciliation
        </CardTitle>
        <CardDescription className="text-xs">
          Sync Google Ads campaigns, ad groups, ads, and lead forms, or run a backstop reconciliation sweep (scheduled every {health.sync.intervalMinutes} min).
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {feedback && (
          <Alert variant={feedback.type === "error" ? "destructive" : "default"}>
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : feedback.type === "error" ? (
              <XCircle className="h-4 w-4" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            <AlertDescription className="text-xs">{feedback.message}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Metadata Sync Box */}
          <div className="rounded-md border border-border/80 p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <FolderSync className="h-4 w-4 text-primary" />
                  <span>Advertising Metadata Sync</span>
                </div>
                <StatusPill status={health.sync.lastMetadataSyncStatus} />
              </div>
              <p className="text-xs text-muted-foreground">
                Last run: {formatGoogleDateTime(health.sync.lastMetadataSyncAt)}
              </p>
            </div>

            {canManage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs gap-1.5 w-full sm:w-auto self-start"
                disabled={!isConnected || isSyncing}
                onClick={handleManualSync}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                <span>{isSyncing ? "Syncing Metadata..." : "Run Metadata Sync"}</span>
              </Button>
            )}
          </div>

          {/* Lead Reconciliation Box */}
          <div className="rounded-md border border-border/80 p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <RotateCcw className="h-4 w-4 text-primary" />
                  <span>Lead Reconciliation Backfill</span>
                </div>
                <StatusPill status={health.sync.lastReconciliationStatus} />
              </div>
              <p className="text-xs text-muted-foreground">
                Last run: {formatGoogleDateTime(health.sync.lastReconciliationAt)}
              </p>
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={lookbackHours}
                  onValueChange={(v) => setLookbackHours(v as "24" | "72" | "168")}
                >
                  <SelectTrigger className="h-8 w-[140px] text-xs">
                    <SelectValue placeholder="Lookback window" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="24" className="text-xs">Last 24 hours</SelectItem>
                    <SelectItem value="72" className="text-xs">Last 72 hours</SelectItem>
                    <SelectItem value="168" className="text-xs">Last 7 days</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  size="sm"
                  className="text-xs gap-1.5"
                  disabled={!isConnected || isReconciling || isReconcileActive}
                  onClick={() => setConfirmReconcileOpen(true)}
                >
                  <RotateCcw className={`h-3.5 w-3.5 ${isReconciling ? "animate-spin" : ""}`} />
                  <span>
                    {isReconcileActive
                      ? "Reconciliation Running"
                      : isReconciling
                        ? "Reconciling..."
                        : "Run Reconciliation Now"}
                  </span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </CardContent>

      <Dialog open={confirmReconcileOpen} onOpenChange={setConfirmReconcileOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-base">Run Google Lead Reconciliation?</DialogTitle>
            <DialogDescription className="text-xs">
              This will drain pending retrieval/processing jobs and scan Google Ads lead form submissions across all active selected child accounts for the last {lookbackHours} hours. Existing leads are deduplicated safely.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={isReconciling}
              onClick={() => setConfirmReconcileOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="text-xs"
              disabled={isReconciling}
              onClick={handleConfirmReconcile}
            >
              {isReconciling ? "Running..." : "Confirm & Reconcile"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
