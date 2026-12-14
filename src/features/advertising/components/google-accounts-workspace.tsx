"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink } from "lucide-react";
import type { GoogleConnectionHealthSnapshot } from "../services/google-oauth.service";
import type { ConnectedGoogleAccountsSummary } from "../repositories/google-account.repository";
import { GoogleChildAccountsManager } from "./google-child-accounts-manager";
import { GoogleChildAccountsReadOnlySummary } from "./google-child-accounts-readonly-summary";

interface GoogleAccountsWorkspaceProps {
  health: GoogleConnectionHealthSnapshot;
  connectedSummary: ConnectedGoogleAccountsSummary;
  canManage: boolean;
}

export function GoogleAccountsWorkspace({
  health,
  connectedSummary,
  canManage,
}: GoogleAccountsWorkspaceProps) {
  const isConnected = health.status === "connected";
  const needsReconnect = health.status === "expired" || health.status === "error";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/advertising/integrations">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Integrations</span>
            </Button>
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight">
                Google Ads MCC &amp; Child Accounts
              </h1>
              {isConnected ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Connected</span>
                </Badge>
              ) : needsReconnect ? (
                <Badge variant="destructive" className="text-[10px] gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  <span>{health.status === "expired" ? "Expired" : "Error"}</span>
                </Badge>
              ) : (
                <Badge variant="secondary" className="text-[10px]">
                  Disconnected
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Manage AHS Google Ads Manager Account (MCC) verification and selected child advertising accounts.
            </p>
          </div>
        </div>

        {canManage && needsReconnect && (
          <a href="/api/integrations/google/connect" className="shrink-0">
            <Button size="sm" className="text-xs gap-1.5">
              <span>Reconnect Google</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
        )}
      </div>

      {health.errorMessage && needsReconnect && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs">{health.errorMessage}</AlertDescription>
        </Alert>
      )}

      {canManage ? (
        <GoogleChildAccountsManager
          initialConnectionStatus={health.status}
          canManage={canManage}
        />
      ) : (
        <GoogleChildAccountsReadOnlySummary
          summary={connectedSummary}
          googleUserEmail={health.googleUserEmail}
        />
      )}
    </div>
  );
}
