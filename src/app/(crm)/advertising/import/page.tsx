import * as React from "react";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getImportBatchesAction } from "@/features/advertising/actions/import.actions";
import { ImportWizard } from "@/features/advertising/components/import-wizard";
import { FileSpreadsheet, History, CheckCircle2, Clock, XCircle, AlertCircle } from "lucide-react";

export default async function AdvertisingImportPage() {
  await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const historyResult = await getImportBatchesAction(1, 10);
  const batches = historyResult.batches || [];

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "staged":
      case "completed":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
            <CheckCircle2 className="h-3 w-3" />
            <span className="capitalize">{status}</span>
          </span>
        );
      case "staging":
      case "processing":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/10 text-blue-600 border border-blue-500/20">
            <Clock className="h-3 w-3 animate-spin" />
            <span className="capitalize">{status}</span>
          </span>
        );
      case "cancelled":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground border border-border">
            <XCircle className="h-3 w-3" />
            <span className="capitalize">{status}</span>
          </span>
        );
      case "failed":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-destructive/10 text-destructive border border-destructive/20">
            <AlertCircle className="h-3 w-3" />
            <span className="capitalize">{status}</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground border border-border">
            <span className="capitalize">{status}</span>
          </span>
        );
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  };

  const formatDate = (val: Date | number | string) => {
    const d = new Date(val);
    return d.toLocaleDateString("en-IN", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div className="space-y-8">
      {/* Page Description */}
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
          <FileSpreadsheet className="h-5 w-5 text-primary" />
          <span>Spreadsheet Lead Import</span>
        </h2>
        <p className="text-xs text-muted-foreground">
          Upload and stage CSV or Excel files. Records are securely parsed and staged into the database in 5 chunks before column mapping and lead intake.
        </p>
      </div>

      {/* Main Import Wizard */}
      <div className="space-y-4">
        <ImportWizard />
      </div>

      {/* Previous Import History Section */}
      <div className="space-y-4 pt-6 border-t border-border/80">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <History className="h-4 w-4 text-muted-foreground" />
              <span>Import History</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Audit trail of previous spreadsheet upload sessions and staging runs.
            </p>
          </div>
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
                    <th className="py-2.5 px-4">Size</th>
                    <th className="py-2.5 px-4">Data Rows</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Uploaded By</th>
                    <th className="py-2.5 px-4">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {batches.map((batch) => (
                    <tr key={batch.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 px-4 font-medium text-foreground max-w-xs truncate">
                        {batch.fileName}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">
                        {formatFileSize(batch.fileSize)}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {batch.totalRows}
                      </td>
                      <td className="py-3 px-4">
                        {getStatusBadge(batch.status)}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">
                        {batch.creatorName || batch.creatorEmail || "System"}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                        {formatDate(batch.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
