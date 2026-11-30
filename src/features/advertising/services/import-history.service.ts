import { ADVERTISING_PERMISSIONS } from "../constants";
import { escapeFormulaInjection } from "./file-validator.service";
import {
  batchIdParamSchema,
  importBatchRowsQuerySchema,
  importHistoryQuerySchema,
  type ImportBatchDetail,
  type ImportRowInspectionItem,
} from "../schemas/import-history.schema";
import {
  getImportBatchDetail,
  getImportBatchesList,
  getImportBatchErrorRowsForExport,
  getImportBatchRows,
} from "../repositories/import.repository";

export interface ImportHistoryActor {
  id: string;
  role: { code: string };
  permissions: string[];
}

export function canManageAllImports(user: ImportHistoryActor): boolean {
  return (
    user.role.code === "super_admin" ||
    user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE)
  );
}

/**
 * Lists paginated import batches visible to the current user.
 */
export async function listImportHistory(
  user: ImportHistoryActor,
  rawQuery: unknown = {}
) {
  const query = importHistoryQuerySchema.parse(rawQuery);
  return await getImportBatchesList({
    userId: user.id,
    canManageAll: canManageAllImports(user),
    page: query.page,
    limit: query.limit,
    status: query.status,
    search: query.search || undefined,
  });
}

/**
 * Retrieves full metadata and counts for a single import batch.
 */
export async function getImportBatchDetailForUser(
  user: ImportHistoryActor,
  rawBatchId: string
): Promise<ImportBatchDetail> {
  const batchId = batchIdParamSchema.parse(rawBatchId);
  return await getImportBatchDetail(
    batchId,
    user.id,
    canManageAllImports(user)
  );
}

/**
 * Lists paginated, filterable rows for a specific import batch.
 */
export async function listImportBatchRowsForUser(
  user: ImportHistoryActor,
  rawBatchId: string,
  rawQuery: unknown = {}
) {
  const batchId = batchIdParamSchema.parse(rawBatchId);
  const query = importBatchRowsQuerySchema.parse(rawQuery);
  return await getImportBatchRows(
    batchId,
    user.id,
    canManageAllImports(user),
    {
      page: query.page,
      limit: query.limit,
      filter: query.filter,
      search: query.search || undefined,
    }
  );
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel DDE) and applies RFC 4180 escaping.
 */
export function formatSafeCsvCell(value: unknown): string {
  const neutralized = escapeFormulaInjection(
    value === null || value === undefined ? "" : typeof value === "number" ? value : String(value)
  );
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function formatRowReasons(row: ImportRowInspectionItem): string {
  const parts: string[] = [];
  for (const err of row.validationErrors) {
    const label = err.field ? `${err.field}: ${err.message}` : err.message;
    if (label && !parts.includes(label)) {
      parts.push(label);
    }
  }
  if (row.errorMessage && !parts.includes(row.errorMessage)) {
    parts.push(row.errorMessage);
  }
  return parts.join("; ") || "Rejected / Failed without detailed reason";
}

function buildSafeReportFilename(sourceFileName: string): string {
  const withoutExt = sourceFileName.replace(/\.[^.]+$/, "");
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `import-errors-${slug || "batch"}.csv`;
}

/**
 * Generates a UTF-8 BOM CSV error report for all failed or validation-rejected rows in a batch.
 */
export async function generateBatchErrorReportCsv(
  user: ImportHistoryActor,
  rawBatchId: string
): Promise<{
  filename: string;
  csvContent: string;
  rowCount: number;
}> {
  const batchId = batchIdParamSchema.parse(rawBatchId);
  const { fileName, rows } = await getImportBatchErrorRowsForExport(
    batchId,
    user.id,
    canManageAllImports(user)
  );

  const rawHeaders: string[] = [];
  const seenHeaders = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row.rawData)) {
      if (!seenHeaders.has(key)) {
        seenHeaders.add(key);
        rawHeaders.push(key);
      }
    }
  }

  const headers = [
    "Sheet Name",
    "Source Row",
    "Failure Category",
    "Row Status",
    "Disposition",
    "Rejection / Error Reasons",
    ...rawHeaders,
  ];

  const lines: string[] = [headers.map(formatSafeCsvCell).join(",")];

  for (const row of rows) {
    const isValidationReject =
      row.validationStatus === "invalid" || row.disposition === "reject";
    const category = isValidationReject
      ? "Validation Rejected"
      : "Processing Failed";

    const cells = [
      row.sheetName,
      row.rowNumber,
      category,
      row.status,
      row.disposition ?? "",
      formatRowReasons(row),
      ...rawHeaders.map((h) => row.rawData[h] ?? ""),
    ];
    lines.push(cells.map(formatSafeCsvCell).join(","));
  }

  return {
    filename: buildSafeReportFilename(fileName),
    csvContent: `\uFEFF${lines.join("\r\n")}`,
    rowCount: rows.length,
  };
}
