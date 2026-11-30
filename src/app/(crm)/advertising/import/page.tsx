import * as React from "react";
import Link from "next/link";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getImportBatchesAction } from "@/features/advertising/actions/import.actions";
import { ImportWizard } from "@/features/advertising/components/import-wizard";
import { ImportStatusBadge } from "@/features/advertising/components/import-history-table";
import { formatImportDate } from "@/features/advertising/utils/format-import-date";
import { Button } from "@/components/ui/button";
import { FileSpreadsheet, History, ArrowRight, Eye, Download } from "lucide-react";

export default async function AdvertisingImportPage() {
  await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const historyResult = await getImportBatchesAction(1, 5);
  const batches = historyResult.batches || [];

  return (
    <div className="space-y-8">
      {/* Page Description */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            <span>Spreadsheet Lead Import</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            Upload and stage CSV or Excel files. Records are securely parsed and staged into the database before column mapping and lead intake.
          </p>
        </div>
        <Link href="/advertising/import/history">
          <Button variant="outline" size="sm" className="h-9 text-xs gap-1.5 shrink-0">
            <History className="h-3.5 w-3.5" />
            <span>View Full Import History</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </Link>
      </div>

      {/* Main Import Wizard */}
      <div className="space-y-4">
        <ImportWizard />
      </div>

      {/* Recent Imports Preview Section */}
      <div className="space-y-4 pt-6 border-t border-border/80">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <History className="h-4 w-4 text-muted-foreground" />
              <span>Recent Imports</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Latest 5 spreadsheet upload sessions. Open full history to search, filter, or inspect all batches.
            </p>
          </div>
          <Link href="/advertising/import/history">
            <Button variant="ghost" size="sm" className="h-8 text-xs gap-1">
              <span>All History</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>

        {batches.length === 0 ? (
          <div className="border border-border/70 rounded-xl p-8 text-center text-xs text-muted-foreground bg-card">
            No previous spreadsheet import batches found.
          </div>
        ) : (
          <div className="border border-border rounded-xl overflow-hidden bg-card">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/50 border-b border-border/80 font-medium text-muted-foreground">
                  <tr>
                    <th className="py-2.5 px-4">File Name</th>
                    <th className="py-2.5 px-4">Imported By</th>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-3 text-right">Total</th>
                    <th className="py-2.5 px-3 text-right">Imported</th>
                    <th className="py-2.5 px-3 text-right">Duplicates</th>
                    <th className="py-2.5 px-3 text-right">Invalid</th>
                    <th className="py-2.5 px-3 text-right">Failed</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {batches.map((batch) => {
                    const hasErrors = batch.invalidCount + batch.runtimeFailedCount > 0;
                    return (
                      <tr key={batch.id} className="hover:bg-muted/30 transition-colors">
                        <td className="py-3 px-4 font-medium text-foreground max-w-xs truncate">
                          <Link
                            href={`/advertising/import/history/${batch.id}`}
                            className="hover:text-primary hover:underline"
                          >
                            {batch.fileName}
                          </Link>
                        </td>
                        <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                          {batch.creatorName || batch.creatorEmail || "System"}
                        </td>
                        <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                          {formatImportDate(batch.createdAt)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono">{batch.totalRows}</td>
                        <td className="py-3 px-3 text-right font-mono text-emerald-600 dark:text-emerald-400">
                          {batch.importedCount}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-amber-600 dark:text-amber-400">
                          {batch.duplicateCount}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-orange-600 dark:text-orange-400">
                          {batch.invalidCount}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-destructive">
                          {batch.runtimeFailedCount}
                        </td>
                        <td className="py-3 px-4">
                          <ImportStatusBadge status={batch.status} />
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Link href={`/advertising/import/history/${batch.id}`}>
                              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1">
                                <Eye className="h-3.5 w-3.5" />
                                <span>Inspect</span>
                              </Button>
                            </Link>
                            {hasErrors && (
                              <a
                                href={`/api/advertising/import/batches/${batch.id}/error-report`}
                                download
                              >
                                <Button variant="outline" size="sm" className="h-7 px-2 text-xs gap-1">
                                  <Download className="h-3.5 w-3.5" />
                                  <span>Errors</span>
                                </Button>
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
