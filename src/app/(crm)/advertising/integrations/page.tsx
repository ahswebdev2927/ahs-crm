import * as React from "react";
import Link from "next/link";
import { getPlatformConnectionsList } from "@/features/advertising/services/advertising-ui.service";
import { getSessionUser } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { MetaConnectionCard } from "@/features/advertising/components/meta-connection-card";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Share2,
  FileSpreadsheet,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  Lock,
} from "lucide-react";

interface IntegrationsPageProps {
  searchParams?: Promise<{
    meta?: string;
    reason?: string;
  }>;
}

export default async function IntegrationsPage({ searchParams }: IntegrationsPageProps) {
  const [connections, user, resolvedParams] = await Promise.all([
    getPlatformConnectionsList(),
    getSessionUser(),
    searchParams ?? Promise.resolve({} as { meta?: string; reason?: string }),
  ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  const metaConn =
    connections.find((c) => c.platform === "meta" && c.ownershipType === "ahs") ?? null;
  const googleConn = connections.find((c) => c.platform === "google");

  const oauthStatus =
    resolvedParams.meta === "connected"
      ? "connected"
      : resolvedParams.meta === "error"
        ? "error"
        : null;
  const oauthReason = typeof resolvedParams.reason === "string" ? resolvedParams.reason : null;

  return (
    <div className="space-y-6">
      {/* Security & Token Architecture Banner */}
      <Card className="border-border/80 bg-muted/20 shadow-2xs">
        <CardContent className="py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-foreground">Secure Credential Storage</div>
              <p className="text-[11px] text-muted-foreground">
                All OAuth access tokens, refresh tokens, and developer tokens are encrypted at rest with AES-256-GCM.
              </p>
            </div>
          </div>
          <Badge variant="outline" className="text-[10px] gap-1 shrink-0">
            <Lock className="h-3 w-3" />
            <span>Encrypted at Rest</span>
          </Badge>
        </CardContent>
      </Card>

      {/* Integration Providers Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {/* Meta Ads Card */}
        <MetaConnectionCard
          connection={metaConn}
          canManage={canManage}
          oauthStatus={oauthStatus}
          oauthReason={oauthReason}
        />

        {/* Google Ads Card */}
        <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
          <CardHeader>
            <div className="flex items-center justify-between mb-1">
              <div className="h-10 w-10 rounded-lg bg-red-100 dark:bg-red-950 flex items-center justify-center text-red-600 dark:text-red-400">
                <Share2 className="h-5 w-5" />
              </div>
              {googleConn?.status === "connected" ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Connected</span>
                </Badge>
              ) : (
                <Badge variant="secondary" className="text-[10px]">
                  Ready for Part 3
                </Badge>
              )}
            </div>
            <CardTitle className="text-base font-semibold">Google Ads MCC</CardTitle>
            <CardDescription className="text-xs">
              Connect AHS Google Ads Manager Account (MCC) to ingest lead form extension submissions directly into CRM.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0 space-y-4">
            <div className="p-3 rounded-lg border border-border/60 bg-muted/20 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Provider:</span>
                <span className="font-medium">Google Ads Manager (MCC)</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ingestion Method:</span>
                <span className="font-medium">REST API + Webhook Push</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Status:</span>
                <span className="font-medium">
                  {googleConn ? googleConn.status : "Part 3 Roadmap"}
                </span>
              </div>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="w-full text-xs justify-between"
              disabled={googleConn?.status !== "connected"}
            >
              <span>{googleConn ? "Configure Google MCC" : "Connect Google (Part 3)"}</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </CardContent>
        </Card>

        {/* CSV & Excel Uploads Card */}
        <Card className="border-border/80 shadow-2xs flex flex-col justify-between">
          <CardHeader>
            <div className="flex items-center justify-between mb-1">
              <div className="h-10 w-10 rounded-lg bg-emerald-100 dark:bg-emerald-950 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                <CheckCircle2 className="h-3 w-3" />
                <span>Foundation Ready</span>
              </Badge>
            </div>
            <CardTitle className="text-base font-semibold">Spreadsheet Import</CardTitle>
            <CardDescription className="text-xs">
              Upload lead lists from CSV and Excel (.xlsx) files with custom column mapping and batch duplicate detection.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0 space-y-4">
            <div className="p-3 rounded-lg border border-border/60 bg-muted/20 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Supported Formats:</span>
                <span className="font-medium">.csv, .xlsx</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Intake Pipeline:</span>
                <span className="font-medium">Shared Intake Service</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Status:</span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  Part 1 Next Step
                </span>
              </div>
            </div>

            <Link href="/advertising/incoming" className="w-full">
              <Button variant="outline" size="sm" className="w-full text-xs justify-between">
                <span>View Imported Leads</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
