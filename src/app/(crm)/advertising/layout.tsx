import * as React from "react";
import Link from "next/link";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { PageHeader } from "@/components/shared/page-header";
import { Megaphone, Inbox, Sliders, Share2, FileSpreadsheet } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function AdvertisingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Enforce server-side authorization: accessible only to users with advertising:view
  await checkPermission("advertising:view");

  return (
    <div className="flex flex-col min-h-full space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
      <div className="flex flex-col space-y-4 sm:flex-row sm:items-center sm:justify-between sm:space-y-0 shrink-0">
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

      {/* Navigation Sub-Tabs */}
      <nav className="flex items-center gap-1 border-b border-border/80 pb-px overflow-x-auto no-scrollbar shrink-0">
        <Link
          href="/advertising"
          className="flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-t-md border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border transition-colors shrink-0"
        >
          <Megaphone className="h-4 w-4" />
          <span>Overview</span>
        </Link>
        <Link
          href="/advertising/incoming"
          className="flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-t-md border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border transition-colors shrink-0"
        >
          <Inbox className="h-4 w-4" />
          <span>Incoming Leads</span>
        </Link>
        <Link
          href="/advertising/campaigns"
          className="flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-t-md border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border transition-colors shrink-0"
        >
          <Sliders className="h-4 w-4" />
          <span>Campaigns & Rules</span>
        </Link>
        <Link
          href="/advertising/import"
          className="flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-t-md border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border transition-colors shrink-0"
        >
          <FileSpreadsheet className="h-4 w-4" />
          <span>Import Leads</span>
        </Link>
        <Link
          href="/advertising/integrations"
          className="flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-t-md border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border transition-colors shrink-0"
        >
          <Share2 className="h-4 w-4" />
          <span>Integrations</span>
        </Link>
      </nav>

      {/* Child Content */}
      <div className="flex-1 w-full">{children}</div>
    </div>
  );
}
