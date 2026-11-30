import * as React from "react";
import Link from "next/link";
import { ArrowLeft, History } from "lucide-react";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { listImportHistory } from "@/features/advertising/services/import-history.service";
import { ImportHistoryTable } from "@/features/advertising/components/import-history-table";
import { Button } from "@/components/ui/button";

export default async function AdvertisingImportHistoryPage() {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const initialData = await listImportHistory(user, { page: 1, limit: 15 });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
            <History className="h-5 w-5 text-primary" />
            <span>Import History & Reporting</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            Inspect previous spreadsheet import batches, review row-level outcomes, and download CSV error reports.
          </p>
        </div>
        <Link href="/advertising/import">
          <Button variant="outline" size="sm" className="h-9 text-xs gap-1.5">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>New Spreadsheet Import</span>
          </Button>
        </Link>
      </div>

      <ImportHistoryTable
        initialBatches={initialData.batches}
        initialTotal={initialData.total}
        initialPage={initialData.page}
        initialTotalPages={initialData.totalPages}
        limit={15}
      />
    </div>
  );
}
