"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Building2, CheckCircle2, Megaphone, Search } from "lucide-react";
import type { ConnectedMetaAssetsSummary } from "../repositories/meta-asset.repository";
import type { MetaWebhookSummaryData } from "./meta-connection-card";
import { formatMetaDateTime } from "../utils/meta-ui";

interface MetaAssetsReadOnlySummaryProps {
  connectedAssets: ConnectedMetaAssetsSummary;
  webhookSummary: MetaWebhookSummaryData | null;
  metaUserName: string | null;
}

function getWebhookBadge(status: string | null) {
  switch (status) {
    case "subscribed":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 border-emerald-500/30 text-[10px]">
          Webhook: Subscribed
        </Badge>
      );
    case "verification_failed":
      return (
        <Badge className="bg-amber-500/15 text-amber-700 border-amber-500/30 text-[10px]">
          Webhook: Verification Failed
        </Badge>
      );
    case "error":
      return (
        <Badge className="bg-destructive/15 text-destructive border-destructive/30 text-[10px]">
          Webhook: Error
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-[10px] text-muted-foreground">
          Webhook: Not Subscribed
        </Badge>
      );
  }
}

export function MetaAssetsReadOnlySummary({
  connectedAssets,
  webhookSummary,
  metaUserName,
}: MetaAssetsReadOnlySummaryProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [assetTab, setAssetTab] = React.useState<"businesses" | "pages" | "adAccounts">(
    "businesses"
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredBusinesses = connectedAssets.businesses.filter(
    (b) =>
      !normalizedQuery ||
      b.name.toLowerCase().includes(normalizedQuery) ||
      b.id.toLowerCase().includes(normalizedQuery)
  );

  const filteredPages = connectedAssets.pages.filter(
    (p) =>
      !normalizedQuery ||
      p.name.toLowerCase().includes(normalizedQuery) ||
      p.externalAccountId.toLowerCase().includes(normalizedQuery) ||
      (p.businessName?.toLowerCase().includes(normalizedQuery) ?? false)
  );

  const filteredAdAccounts = connectedAssets.adAccounts.filter(
    (a) =>
      !normalizedQuery ||
      a.name.toLowerCase().includes(normalizedQuery) ||
      a.externalAccountId.toLowerCase().includes(normalizedQuery) ||
      (a.businessName?.toLowerCase().includes(normalizedQuery) ?? false)
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight">
            Connected Meta Assets (Read-Only)
          </h2>
          <p className="text-xs text-muted-foreground">
            Persisted Business Portfolios, Facebook Pages, and Ad Accounts authorized by{" "}
            <span className="font-medium text-foreground">{metaUserName ?? "—"}</span>.
          </p>
        </div>
        {webhookSummary && (
          <Badge variant={webhookSummary.configured ? "outline" : "secondary"} className="text-[11px] self-start sm:self-auto">
            Webhooks: {webhookSummary.subscribedPagesCount}/{webhookSummary.connectedPagesCount} subscribed · Last event{" "}
            {formatMetaDateTime(webhookSummary.lastEventAt)}
          </Badge>
        )}
      </div>

      <div className="relative max-w-sm">
        <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search businesses, pages, or ad accounts..."
          className="pl-8 h-8 text-xs"
          aria-label="Filter connected Meta assets"
        />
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
            <span>Businesses ({connectedAssets.businesses.length})</span>
          </TabsTrigger>
          <TabsTrigger value="pages" className="text-xs gap-1.5">
            <span>Facebook Pages ({connectedAssets.pages.length})</span>
          </TabsTrigger>
          <TabsTrigger value="adAccounts" className="text-xs gap-1.5">
            <Megaphone className="h-3.5 w-3.5" />
            <span>Ad Accounts ({connectedAssets.adAccounts.length})</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="businesses" className="mt-0">
          <Card className="border-border/80 shadow-2xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Connected Meta Businesses</CardTitle>
              <CardDescription className="text-xs">
                Business Portfolios associated with configured Pages and Ad Accounts.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              {filteredBusinesses.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4 text-center">
                  {normalizedQuery
                    ? "No connected Businesses matched your search."
                    : "No Business Portfolio metadata stored — assets are grouped under Direct / Personal."}
                </p>
              ) : (
                <div className="rounded-md border border-border/80 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-xs">Business Name</TableHead>
                        <TableHead className="text-xs">Business ID</TableHead>
                        <TableHead className="text-xs">Connected Pages</TableHead>
                        <TableHead className="text-xs">Connected Ad Accounts</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredBusinesses.map((biz) => {
                        const pagesCount = connectedAssets.pages.filter(
                          (p) => p.businessId === biz.id
                        ).length;
                        const accountsCount = connectedAssets.adAccounts.filter(
                          (a) => a.businessId === biz.id
                        ).length;
                        return (
                          <TableRow key={biz.id}>
                            <TableCell className="text-xs font-medium">{biz.name}</TableCell>
                            <TableCell className="text-[11px] font-mono text-muted-foreground">
                              {biz.id}
                            </TableCell>
                            <TableCell className="text-xs tabular-nums">{pagesCount}</TableCell>
                            <TableCell className="text-xs tabular-nums">{accountsCount}</TableCell>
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

        <TabsContent value="pages" className="mt-0">
          <Card className="border-border/80 shadow-2xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Connected Facebook Pages</CardTitle>
              <CardDescription className="text-xs">
                Pages currently configured for AHS Lead Ads ingestion.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              {filteredPages.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4 text-center">
                  {normalizedQuery
                    ? "No connected Facebook Pages matched your search."
                    : "No Facebook Pages are currently selected."}
                </p>
              ) : (
                <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                  {filteredPages.map((page) => (
                    <div
                      key={page.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-medium text-foreground flex flex-wrap items-center gap-2">
                          <span>{page.name}</span>
                          <span className="text-[10px] font-mono text-muted-foreground">
                            {page.externalAccountId}
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          Business: {page.businessName ?? "Direct / Personal"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <Badge className="bg-emerald-500/15 text-emerald-700 border-emerald-500/30 text-[10px]">
                          Configured
                        </Badge>
                        {getWebhookBadge(page.webhookSubscriptionStatus)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="adAccounts" className="mt-0">
          <Card className="border-border/80 shadow-2xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Connected Meta Ad Accounts</CardTitle>
              <CardDescription className="text-xs">
                Ad Accounts currently configured for campaign metadata synchronization.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              {filteredAdAccounts.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4 text-center">
                  {normalizedQuery
                    ? "No connected Ad Accounts matched your search."
                    : "No Ad Accounts are currently selected."}
                </p>
              ) : (
                <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                  {filteredAdAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-medium text-foreground flex flex-wrap items-center gap-2">
                          <span>{acc.name}</span>
                          <span className="text-[10px] font-mono text-muted-foreground">
                            {acc.externalAccountId}
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>Currency: {acc.currency}</span>
                          <span>Timezone: {acc.timezone}</span>
                          <span>Business: {acc.businessName ?? "Direct / Personal"}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {acc.accountStatusLabel && (
                          <Badge variant="outline" className="text-[10px]">
                            {acc.accountStatusLabel}
                          </Badge>
                        )}
                        <Badge className="bg-emerald-500/15 text-emerald-700 border-emerald-500/30 text-[10px] gap-1">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Configured</span>
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
