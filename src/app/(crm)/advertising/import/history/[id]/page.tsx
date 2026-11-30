import * as React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  getImportBatchDetailForUser,
  listImportBatchRowsForUser,
} from "@/features/advertising/services/import-history.service";
import { ImportBatchDetailView } from "@/features/advertising/components/import-batch-detail";
import { AppError } from "@/lib/errors/AppError";
import { Button } from "@/components/ui/button";

export default async function AdvertisingImportBatchDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const { id } = await params;

  let batch;
  let rowsResult;
  let forbiddenMessage: string | null = null;

  try {
    [batch, rowsResult] = await Promise.all([
      getImportBatchDetailForUser(user, id),
      listImportBatchRowsForUser(user, id, { page: 1, limit: 25, filter: "all" }),
    ]);
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 404) {
      notFound();
    }
    if (err instanceof AppError && err.statusCode === 403) {
      forbiddenMessage = err.message;
    } else {
      throw err;
    }
  }

  if (forbiddenMessage || !batch || !rowsResult) {
    return (
      <div className="border border-destructive/30 rounded-xl p-8 text-center space-y-3 bg-card">
        <h2 className="text-base font-semibold text-foreground">Access Restricted</h2>
        <p className="text-xs text-muted-foreground">
          {forbiddenMessage || "You do not have permission to view this import batch."}
        </p>
        <Link href="/advertising/import/history">
          <Button variant="outline" size="sm" className="text-xs">
            Back to Import History
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <ImportBatchDetailView
      initialBatch={batch}
      initialRows={rowsResult.rows}
      initialTotalRows={rowsResult.total}
      initialTotalPages={rowsResult.totalPages}
    />
  );
}
