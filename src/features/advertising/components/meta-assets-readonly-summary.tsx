"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Building2, CheckCircle2, Megaphone } from "lucide-react";
import type { ConnectedMetaAssetsSummary } from "../repositories/meta-asset.repository";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import { formatMetaDateTime } from "../utils/meta-ui";

interface MetaAssetsReadOnlySummaryProps {
  connectedAssets: ConnectedMetaAssetsSummary;
  webhookSummary: MetaWebhookSummaryData | null;
  metaUserName: string | null;
}

export function MetaAssetsReadOnlySummary({
  connectedAssets,
  webhookSummary,
  metaUserName,
}: MetaAssetsReadOnlySummaryProps) {
  return (
    <Card className="border-border/80 shadow-2xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Building2 className="h-4 w-4 text-primary" />
          <span>Connected Meta Business Assets (Read-Only)</span>
        </CardTitle>
        <CardDescription className="text-xs">
          Persisted Business Portfolios, Facebook Pages, Ad Accounts, and Webhook status.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-3 rounded-lg border border-border/70 bg-muted/20 space-y-2">
            <div className="font-semibold text-foreground">Business &amp; Authorization</div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Authorized Meta User:</span>
              <span className="font-medium">{metaUserName ?? "—"}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Businesses:</span>
              <span className="font-medium text-right">
                {connectedAssets.businesses.length > 0
                  ? connectedAssets.businesses.map((b) => b.name).join(", ")
                  : "Direct / Unassigned"}
              </span>
            </div>
          </div>

          {webhookSummary && (
            <div className="p-3 rounded-lg border border-border/70 bg-muted/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">Webhook Subscriptions</span>
                <Badge
                  variant={webhookSummary.configured ? "default" : "secondary"}
                  className="text-[10px]"
                >
                  {webhookSummary.configured ? "Configured" : "Setup Incomplete"}
                </Badge>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Subscribed Pages:</span>
                <span className="font-medium">
                  {webhookSummary.subscribedPagesCount} / {webhookSummary.connectedPagesCount}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Last Event:</span>
                <span className="font-medium">{formatMetaDateTime(webhookSummary.lastEventAt)}</span>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Selected Pages */}
          <div className="p-3 rounded-lg border border-border/70 space-y-2">
            <div className="font-semibold text-foreground flex items-center justify-between">
              <span>Selected Facebook Pages</span>
              <Badge variant="secondary" className="text-[10px]">
                {connectedAssets.pages.length}
              </Badge>
            </div>
            {connectedAssets.pages.length === 0 ? (
              <p className="text-muted-foreground">No Facebook Pages selected.</p>
            ) : (
              <ul className="space-y-1.5">
                {connectedAssets.pages.map((page) => (
                  <li
                    key={page.id}
                    className="flex items-center justify-between gap-2 rounded border border-border/50 bg-muted/10 px-2.5 py-1.5"
                  >
                    <span className="font-medium truncate">{page.name}</span>
                    <span className="text-[10px] font-mono text-muted-foreground shrink-0">
                      {page.externalAccountId}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Selected Ad Accounts */}
          <div className="p-3 rounded-lg border border-border/70 space-y-2">
            <div className="font-semibold text-foreground flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Megaphone className="h-3.5 w-3.5 text-primary" />
                <span>Selected Ad Accounts</span>
              </span>
              <Badge variant="secondary" className="text-[10px]">
                {connectedAssets.adAccounts.length}
              </Badge>
            </div>
            {connectedAssets.adAccounts.length === 0 ? (
              <p className="text-muted-foreground">No Ad Accounts selected.</p>
            ) : (
              <ul className="space-y-1.5">
                {connectedAssets.adAccounts.map((acc) => (
                  <li
                    key={acc.id}
                    className="flex items-center justify-between gap-2 rounded border border-border/50 bg-muted/10 px-2.5 py-1.5"
                  >
                    <span className="font-medium truncate">{acc.name}</span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      <Badge variant="outline" className="text-[10px]">
                        {acc.currency}
                      </Badge>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
