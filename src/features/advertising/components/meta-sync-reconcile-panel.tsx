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
import type { MetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import { formatMetaDateTime } from "../utils/meta-ui";

interface MetaSyncReconcilePanelProps {
  health: MetaIntegrationHealthSnapshot;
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

export function MetaSyncReconcilePanel({
  health,
  canManage,
  onActionTriggered,
}: MetaSyncReconcilePanelProps) {
  const [lookbackHours, setLookbackHours] = React.useState<"24" | "72" | "168">("24");
  const [confirmReconcileOpen, setConfirmReconcileOpen] = React.useState(false);
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [isReconciling, setIsReconciling] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "info" | "error";
    message: string;
  } | null>(null);

  const isConnected = health.connection?.status === "connected";
  const reconcileCounts = health.jobs.countsByType?.meta_reconciliation;
  const isReconcileActive =
    (reconcileCounts?.pending ?? 0) > 0 || (reconcileCounts?.running ?? 0) > 0;

  async function handleManualSync() {
    setIsSyncing(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/meta/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: {
          summary?: {
            campaignsUpserted?: number;
            adSetsUpserted?: number;
            adsUpserted?: number;
            leadFormsUpserted?: number;
          };
        };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to synchronize Meta metadata.",
        });
        return;
      }

      const s = payload.data?.summary;
      setFeedback({
        type: "success",
        message: `Metadata synced: ${s?.campaignsUpserted ?? 0} campaigns, ${s?.adSetsUpserted ?? 0} ad sets, ${s?.adsUpserted ?? 0} ads, ${s?.leadFormsUpserted ?? 0} lead forms.`,
      });
      await onActionTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while synchronizing Meta metadata.",
      });
    } finally {
      setIsSyncing(false);
    }
  }

  async function handleConfirmReconcile() {
    setIsReconciling(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/integrations/meta/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownershipType: "ahs",
          lookbackHours: Number(lookbackHours),
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: { alreadyQueued?: boolean };
      } | null;

      if (!response.ok || !payload?.status) {
        setFeedback({
          type: "error",
          message: payload?.message ?? "Failed to queue Meta lead reconciliation.",
        });
        setConfirmReconcileOpen(false);
        return;
      }

      setConfirmReconcileOpen(false);
      setFeedback({
        type: payload.data?.alreadyQueued ? "info" : "success",
        message:
          payload.message ??
          (payload.data?.alreadyQueued
            ? "A Meta reconciliation job is already queued or running."
            : "Meta reconciliation job queued."),
      });
      await onActionTriggered();
    } catch {
      setFeedback({
        type: "error",
        message: "Network error while queuing Meta reconciliation.",
      });
      setConfirmReconcileOpen(false);
    } finally {
      setIsReconciling(false);
    }
  }

  return (
    <>
      <Card className="border-border/80 shadow-2xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <FolderSync className="h-4 w-4 text-primary" />
            <span>Synchronization &amp; Lead Reconciliation</span>
          </CardTitle>
          <CardDescription className="text-xs">
            Monitor metadata sync and scheduled lead recovery, or trigger manual runs when needed.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {feedback && (
            <Alert
              variant={feedback.type === "error" ? "destructive" : "default"}
              className={
                feedback.type === "success"
                  ? "border-emerald-500/40 bg-emerald-500/10 py-2.5"
                  : "py-2.5"
              }
            >
              {feedback.type === "error" ? (
                <XCircle className="h-4 w-4" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <AlertDescription className="text-xs">{feedback.message}</AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Metadata Sync Box */}
            <div className="p-3.5 rounded-lg border border-border/70 bg-muted/20 flex flex-col justify-between gap-3">
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">Advertising Metadata Sync</span>
                  <StatusPill status={health.sync.lastMetadataSyncStatus} />
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Last Run:</span>
                  <span className="font-medium">
                    {formatMetaDateTime(health.sync.lastMetadataSyncAt)}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Refreshes Campaigns, Ad Sets, Ads, and Lead Forms from selected Ad Accounts &amp; Pages.
                </p>
              </div>

              {canManage && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-xs h-8 gap-1.5 self-start"
                  disabled={!isConnected || isSyncing}
                  onClick={() => void handleManualSync()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                  <span>{isSyncing ? "Syncing Metadata..." : "Sync Metadata Now"}</span>
                </Button>
              )}
            </div>

            {/* Lead Reconciliation Box */}
            <div className="p-3.5 rounded-lg border border-border/70 bg-muted/20 flex flex-col justify-between gap-3">
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">Lead Recovery Reconciliation</span>
                  <StatusPill status={health.sync.lastReconciliationStatus} />
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Last Run:</span>
                  <span className="font-medium">
                    {formatMetaDateTime(health.sync.lastReconciliationAt)}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Backfills any missed webhook submissions from Meta Lead Forms without creating duplicates.
                </p>
              </div>

              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={lookbackHours}
                    onValueChange={(val) => {
                      if (val === "24" || val === "72" || val === "168") {
                        setLookbackHours(val);
                      }
                    }}
                    disabled={!isConnected || isReconciling || isReconcileActive}
                  >
                    <SelectTrigger className="h-8 w-[125px] text-xs">
                      <SelectValue placeholder="Lookback" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="24">Last 24 hours</SelectItem>
                      <SelectItem value="72">Last 72 hours</SelectItem>
                      <SelectItem value="168">Last 7 days</SelectItem>
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    size="sm"
                    className="text-xs h-8 gap-1.5"
                    disabled={!isConnected || isReconciling || isReconcileActive}
                    onClick={() => setConfirmReconcileOpen(true)}
                  >
                    <RotateCcw
                      className={`h-3.5 w-3.5 ${isReconciling || isReconcileActive ? "animate-spin" : ""}`}
                    />
                    <span>
                      {isReconcileActive
                        ? "Reconciliation Running..."
                        : "Reconcile Missing Leads"}
                    </span>
                  </Button>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Dialog open={confirmReconcileOpen} onOpenChange={setConfirmReconcileOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run Manual Meta Lead Reconciliation?</DialogTitle>
            <DialogDescription>
              This queues a background reconciliation job covering the last{" "}
              <strong>
                {lookbackHours === "24"
                  ? "24 hours"
                  : lookbackHours === "72"
                    ? "72 hours"
                    : "7 days"}
              </strong>{" "}
              across all connected Lead Forms. Existing leads are deduplicated automatically.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmReconcileOpen(false)}
              disabled={isReconciling}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void handleConfirmReconcile()}
              disabled={isReconciling}
            >
              {isReconciling ? "Queuing..." : "Start Reconciliation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
