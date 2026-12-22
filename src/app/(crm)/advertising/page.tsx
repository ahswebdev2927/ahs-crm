import * as React from "react";
import Link from "next/link";
import { getAdvertisingOverviewMetrics } from "@/features/advertising/services/advertising-ui.service";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Inbox,
  CheckCircle2,
  CopyX,
  UserX,
  Megaphone,
  Share2,
  Sliders,
  FileSpreadsheet,
  ArrowRight,
} from "lucide-react";

export default async function AdvertisingOverviewPage() {
  const metrics = await getAdvertisingOverviewMetrics();

  return (
    <div className="space-y-6">
      <div className="flex flex-col space-y-4 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <Megaphone className="h-6 w-6 text-primary" />
            Lead Acquisition & Advertising
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Connect AHS advertising accounts, monitor incoming lead queues, and configure sales team distribution rules.
          </p>
        </div>
      </div>

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Total Ingested Leads
            </CardTitle>
            <Inbox className="h-4 w-4 text-blue-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-foreground">{metrics.totalIncoming}</div>
            <p className="text-xs text-muted-foreground mt-1">Across all ad channels & uploads</p>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Processed to CRM
            </CardTitle>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
              {metrics.totalProcessed}
            </div>
            <p className="text-xs text-muted-foreground mt-1">Active leads in sales pipeline</p>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Duplicate Inquiries
            </CardTitle>
            <CopyX className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">
              {metrics.totalDuplicates}
            </div>
            <p className="text-xs text-muted-foreground mt-1">Matched & appended to timeline</p>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Unassigned Queue
            </CardTitle>
            <UserX className="h-4 w-4 text-purple-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">
              {metrics.unassignedLeads}
            </div>
            <p className="text-xs text-muted-foreground mt-1">Leads awaiting manual triage</p>
          </CardContent>
        </Card>
      </div>

      {/* Platform Volume Breakdown */}
      <Card className="border-border/80 shadow-2xs">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Source Distribution</CardTitle>
          <CardDescription>Volume of captured leads categorized by acquisition provider</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            <div className="flex items-center gap-3 p-3.5 rounded-lg border border-border/60 bg-muted/20">
              <div className="h-10 w-10 rounded-md bg-blue-100 dark:bg-blue-950 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <Megaphone className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs text-muted-foreground font-medium">Meta Lead Ads</div>
                <div className="text-lg font-bold text-foreground">{metrics.platformBreakdown.meta}</div>
              </div>
            </div>

            <div className="flex items-center gap-3 p-3.5 rounded-lg border border-border/60 bg-muted/20">
              <div className="h-10 w-10 rounded-md bg-red-100 dark:bg-red-950 flex items-center justify-center text-red-600 dark:text-red-400">
                <Share2 className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs text-muted-foreground font-medium">Google Ads Forms</div>
                <div className="text-lg font-bold text-foreground">{metrics.platformBreakdown.google}</div>
              </div>
            </div>

            <div className="flex items-center gap-3 p-3.5 rounded-lg border border-border/60 bg-muted/20">
              <div className="h-10 w-10 rounded-md bg-emerald-100 dark:bg-emerald-950 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs text-muted-foreground font-medium">CSV Uploads</div>
                <div className="text-lg font-bold text-foreground">{metrics.platformBreakdown.csv}</div>
              </div>
            </div>

            <div className="flex items-center gap-3 p-3.5 rounded-lg border border-border/60 bg-muted/20">
              <div className="h-10 w-10 rounded-md bg-purple-100 dark:bg-purple-950 flex items-center justify-center text-purple-600 dark:text-purple-400">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs text-muted-foreground font-medium">Excel (.xlsx)</div>
                <div className="text-lg font-bold text-foreground">{metrics.platformBreakdown.excel}</div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Module Navigation Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="border-border/80 shadow-2xs hover:border-primary/40 transition-colors flex flex-col justify-between">
          <CardHeader>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Inbox className="h-4 w-4 text-primary" />
              Incoming Leads Queue
            </CardTitle>
            <CardDescription className="text-xs">
              View all ingested lead submissions, duplicate detection audits, and pipeline creation links.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Link href="/advertising/incoming">
              <Button variant="outline" size="sm" className="w-full justify-between">
                <span>View Queue</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs hover:border-primary/40 transition-colors flex flex-col justify-between">
          <CardHeader>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Sliders className="h-4 w-4 text-primary" />
              Campaign Lead Assignment
            </CardTitle>
            <CardDescription className="text-xs">
              Configure deterministic percentage distribution (e.g. 50/30/20) and single sales rep routing.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Link href="/advertising/campaigns">
              <Button variant="outline" size="sm" className="w-full justify-between">
                <span>Configure Rules</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </CardContent>
        </Card>

        <Card className="border-border/80 shadow-2xs hover:border-primary/40 transition-colors flex flex-col justify-between">
          <CardHeader>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Share2 className="h-4 w-4 text-primary" />
              Ad Platform Integrations
            </CardTitle>
            <CardDescription className="text-xs">
              Manage OAuth connections, webhook status, and access tokens for Meta and Google Ads.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Link href="/advertising/integrations">
              <Button variant="outline" size="sm" className="w-full justify-between">
                <span>Manage Accounts</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
