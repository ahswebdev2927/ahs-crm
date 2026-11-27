import Papa from "papaparse";
import ExcelJS from "exceljs";
import { AppError } from "@/lib/errors/AppError";
import { FILE_UPLOAD_CONFIG } from "../constants";
import {
  validateCsvEncoding,
  validateFileBasics,
  validateXlsxArchive,
} from "./file-validator.service";

export interface FlatStagingRow {
  sheetName: string;
  rowNumber: number; // 1-based original row number
  rawData: Record<string, string>; // Complete unmodified cell values
}

export interface SheetSummary {
  name: string;
  rowCount: number;
  headers: string[];
}

export interface ParseResult {
  fileName: string;
  fileSize: number;
  fileType: "csv" | "xlsx";
  selectedSheet: string;
  headerRowNumber: number;
  sheets: SheetSummary[];
  totalRows: number;
  flattenedRows: FlatStagingRow[];
}

export interface PreviewRow {
  rowNumber: number; // 1-based original row number
  cells: string[];
}

export interface InspectSheetSummary {
  name: string;
  estimatedRowCount: number;
  detectedHeaderRow: number;
  headers: string[];
  previewRows: PreviewRow[];
}

export interface InspectResult {
  fileName: string;
  fileSize: number;
  fileType: "csv" | "xlsx";
  sheets: InspectSheetSummary[];
}

export interface ParseSpreadsheetOptions {
  selectedSheet?: string;
  headerRowNumber?: number;
}

const PREVIEW_ROW_LIMIT = 10;

/**
 * Checks whether an array of cell strings contains at least one non-empty value.
 */
function isNonEmptyCells(cells: string[]): boolean {
  return cells.some((val) => val !== null && val !== undefined && String(val).trim() !== "");
}

/**
 * Checks whether an extracted row object contains any non-empty cell values.
 */
function isNonEmptyRow(row: Record<string, string>): boolean {
  return Object.values(row).some((val) => val !== null && val !== undefined && String(val).trim() !== "");
}

/**
 * Trims trailing empty cells from a raw cell array.
 */
function trimTrailingEmptyCells(cells: string[]): string[] {
  let end = cells.length;
  while (end > 0 && String(cells[end - 1] ?? "").trim() === "") {
    end--;
  }
  return cells.slice(0, end);
}

/**
 * Normalizes header cells, fills internal empty header slots as Column_N,
 * and rejects duplicate headers (case-insensitive trimmed check).
 */
function normalizeHeaderCells(rawCells: string[], strict: boolean = true): string[] {
  const trimmedCells = trimTrailingEmptyCells(rawCells);
  if (trimmedCells.length === 0 || !isNonEmptyCells(trimmedCells)) {
    if (strict) {
      throw new AppError("No headers detected in the selected header row.", 400, "EMPTY_HEADERS");
    }
    return [];
  }

  const headers = trimmedCells.map((h, i) => {
    const cleaned = String(h ?? "").trim();
    return cleaned || `Column_${i + 1}`;
  });

  if (strict) {
    const seen = new Map<string, string>();
    const duplicates = new Set<string>();

    for (const header of headers) {
      const key = header.toLowerCase();
      if (seen.has(key)) {
        duplicates.add(header);
      } else {
        seen.set(key, header);
      }
    }

    if (duplicates.size > 0) {
      throw new AppError(
        `Duplicate column headers detected: ${Array.from(duplicates).join(", ")}. Please ensure all column headers are unique.`,
        400,
        "DUPLICATE_HEADERS"
      );
    }
  }

  return headers;
}

/**
 * Validates column count for a data row, pads missing trailing cells with "",
 * and returns null for empty rows.
 */
function extractValidatedRow(
  rawCells: string[],
  headers: string[],
  rowNumber: number,
  sheetName: string
): Record<string, string> | null {
  // Reject rows that have non-empty data beyond the header column count
  for (let idx = headers.length; idx < rawCells.length; idx++) {
    const extraVal = rawCells[idx];
    if (extraVal !== undefined && extraVal !== null && String(extraVal).trim() !== "") {
      throw new AppError(
        `Row ${rowNumber} in "${sheetName}" has data in column ${idx + 1}, exceeding the ${headers.length} header columns.`,
        400,
        "COLUMN_COUNT_MISMATCH"
      );
    }
  }

  const rowObj: Record<string, string> = {};
  for (let colIdx = 0; colIdx < headers.length; colIdx++) {
    const val = rawCells[colIdx];
    rowObj[headers[colIdx]] = val !== undefined && val !== null ? String(val) : "";
  }

  return isNonEmptyRow(rowObj) ? rowObj : null;
}

/**
 * Safely extracts string text from an ExcelJS cell (handling rich text, formulas, hyperlinks, dates).
 */
function extractExcelCellText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) {
    return "";
  }

  if (typeof val === "object") {
    if (val instanceof Date) {
      return cell.text && cell.text.trim() !== "" ? cell.text : val.toISOString();
    }
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text ?? "").join("");
    }
    if ("result" in val) {
      return val.result !== undefined && val.result !== null ? String(val.result) : (cell.text ?? "");
    }
    if ("text" in val && typeof val.text === "string") {
      return val.text;
    }
    if ("error" in val) {
      return cell.text ?? "";
    }
  }

  if (cell.text !== undefined && cell.text !== null && cell.text !== "") {
    return cell.text;
  }

  return String(val);
}

/**
 * Extracts a dense 0-indexed string array from an ExcelJS Row, preserving sparse column positions.
 */
function extractExcelRowCells(row: ExcelJS.Row): string[] {
  const cells: string[] = [];
  row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    cells[colNumber - 1] = extractExcelCellText(cell);
  });
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === undefined) {
      cells[i] = "";
    }
  }
  return cells;
}

/**
 * Parses CSV content using PapaParse and validates syntax errors.
 */
function parseCsvContent(buffer: Buffer): string[][] {
  const content = validateCsvEncoding(buffer);
  const parsed = Papa.parse<string[]>(content, {
    skipEmptyLines: false,
  });

  if (parsed.errors && parsed.errors.length > 0) {
    const fatal = parsed.errors.find(
      (err) =>
        err.type === "Quotes" ||
        err.code === "MissingQuotes" ||
        err.code === "InvalidQuotes"
    );
    if (fatal) {
      const lineInfo = fatal.row !== undefined ? ` at line ${fatal.row + 1}` : "";
      throw new AppError(`Failed to parse CSV file${lineInfo}: ${fatal.message}`, 400, "CSV_PARSE_ERROR");
    }
  }

  return parsed.data || [];
}

/**
 * Resolves the 0-based index of the header row from a list of 1-based rows.
 */
function resolveHeaderRowIndex(
  rows: Array<{ rowNumber: number; cells: string[] }>,
  requestedHeaderRow?: number
): number {
  if (requestedHeaderRow !== undefined) {
    const idx = rows.findIndex((r) => r.rowNumber === requestedHeaderRow);
    if (idx === -1 || !isNonEmptyCells(rows[idx].cells)) {
      throw new AppError(
        `Specified header row ${requestedHeaderRow} is empty or does not exist in the worksheet.`,
        400,
        "INVALID_HEADER_ROW"
      );
    }
    return idx;
  }

  const firstNonEmptyIdx = rows.findIndex((r) => isNonEmptyCells(r.cells));
  if (firstNonEmptyIdx === -1) {
    throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }
  return firstNonEmptyIdx;
}

/**
 * Parses CSV buffer into structured rows and sheet summaries.
 */
function parseCsvBuffer(
  buffer: Buffer,
  fileName: string,
  options?: ParseSpreadsheetOptions
): ParseResult {
  const rawRows = parseCsvContent(buffer);
  if (rawRows.length === 0) {
    throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }

  const numberedRows = rawRows.map((cells, idx) => ({
    rowNumber: idx + 1,
    cells: cells.map((c) => (c !== undefined && c !== null ? String(c) : "")),
  }));

  const headerIdx = resolveHeaderRowIndex(numberedRows, options?.headerRowNumber);
  const headerRowNumber = numberedRows[headerIdx].rowNumber;
  const headers = normalizeHeaderCells(numberedRows[headerIdx].cells, true);

  const flattenedRows: FlatStagingRow[] = [];
  for (let i = headerIdx + 1; i < numberedRows.length; i++) {
    const { rowNumber, cells } = numberedRows[i];
    const rowObj = extractValidatedRow(cells, headers, rowNumber, "default");
    if (rowObj) {
      flattenedRows.push({
        sheetName: "default",
        rowNumber,
        rawData: rowObj,
      });
    }
  }

  if (flattenedRows.length === 0) {
    throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }

  if (flattenedRows.length > FILE_UPLOAD_CONFIG.MAX_ROW_COUNT) {
    throw new AppError(
      `Spreadsheet contains ${flattenedRows.length} data rows, exceeding the maximum limit of ${FILE_UPLOAD_CONFIG.MAX_ROW_COUNT} rows.`,
      400,
      "ROW_LIMIT_EXCEEDED"
    );
  }

  return {
    fileName,
    fileSize: buffer.length,
    fileType: "csv",
    selectedSheet: "default",
    headerRowNumber,
    sheets: [
      {
        name: "default",
        rowCount: flattenedRows.length,
        headers,
      },
    ],
    totalRows: flattenedRows.length,
    flattenedRows,
  };
}

/**
 * Loads and validates an ExcelJS workbook from an XLSX buffer.
 */
async function loadValidatedWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  validateXlsxArchive(buffer);

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Invalid Excel archive.";
    throw new AppError(`Failed to read Excel workbook: ${msg}`, 400, "XLSX_PARSE_ERROR");
  }

  if (!workbook.worksheets || workbook.worksheets.length === 0) {
    throw new AppError("Excel workbook contains no readable worksheets.", 400, "EMPTY_WORKBOOK");
  }

  if (workbook.worksheets.length > FILE_UPLOAD_CONFIG.MAX_WORKSHEETS) {
    throw new AppError(
      `Workbook contains ${workbook.worksheets.length} worksheets, exceeding safety limit of ${FILE_UPLOAD_CONFIG.MAX_WORKSHEETS}.`,
      400,
      "EXCESSIVE_WORKSHEETS"
    );
  }

  return workbook;
}

/**
 * Parses ONLY the selected worksheet from an XLSX buffer into structured rows.
 */
async function parseXlsxBuffer(
  buffer: Buffer,
  fileName: string,
  options?: ParseSpreadsheetOptions
): Promise<ParseResult> {
  const workbook = await loadValidatedWorkbook(buffer);

  let targetWorksheet: ExcelJS.Worksheet | undefined;
  if (options?.selectedSheet) {
    targetWorksheet = workbook.worksheets.find((ws) => ws.name === options.selectedSheet);
    if (!targetWorksheet) {
      throw new AppError(
        `Worksheet "${options.selectedSheet}" was not found in the workbook.`,
        400,
        "WORKSHEET_NOT_FOUND"
      );
    }
  } else if (workbook.worksheets.length === 1) {
    targetWorksheet = workbook.worksheets[0];
  } else {
    throw new AppError(
      "Worksheet selection is required for multi-sheet Excel workbooks.",
      400,
      "WORKSHEET_SELECTION_REQUIRED"
    );
  }

  const sheetName = targetWorksheet.name || "Sheet1";
  const numberedRows: Array<{ rowNumber: number; cells: string[] }> = [];
  let totalPopulatedCells = 0;

  targetWorksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells = extractExcelRowCells(row);
    totalPopulatedCells += cells.length;
    if (totalPopulatedCells > FILE_UPLOAD_CONFIG.MAX_TOTAL_CELLS) {
      throw new AppError(
        `Worksheet "${sheetName}" exceeds maximum safety limit of ${FILE_UPLOAD_CONFIG.MAX_TOTAL_CELLS} cells.`,
        400,
        "TOTAL_CELLS_LIMIT_EXCEEDED"
      );
    }
    numberedRows.push({ rowNumber, cells });
  });

  if (numberedRows.length === 0) {
    throw new AppError(`Worksheet "${sheetName}" contains zero usable data rows.`, 400, "EMPTY_DATA_ROWS");
  }

  const headerIdx = resolveHeaderRowIndex(numberedRows, options?.headerRowNumber);
  const headerRowNumber = numberedRows[headerIdx].rowNumber;
  const headers = normalizeHeaderCells(numberedRows[headerIdx].cells, true);

  const flattenedRows: FlatStagingRow[] = [];
  for (let i = headerIdx + 1; i < numberedRows.length; i++) {
    const { rowNumber, cells } = numberedRows[i];
    const rowObj = extractValidatedRow(cells, headers, rowNumber, sheetName);
    if (rowObj) {
      flattenedRows.push({
        sheetName,
        rowNumber,
        rawData: rowObj,
      });
    }
  }

  if (flattenedRows.length === 0) {
    throw new AppError(`Worksheet "${sheetName}" contains zero usable data rows.`, 400, "EMPTY_DATA_ROWS");
  }

  if (flattenedRows.length > FILE_UPLOAD_CONFIG.MAX_ROW_COUNT) {
    throw new AppError(
      `Worksheet "${sheetName}" contains ${flattenedRows.length} data rows, exceeding the maximum limit of ${FILE_UPLOAD_CONFIG.MAX_ROW_COUNT} rows.`,
      400,
      "ROW_LIMIT_EXCEEDED"
    );
  }

  return {
    fileName,
    fileSize: buffer.length,
    fileType: "xlsx",
    selectedSheet: sheetName,
    headerRowNumber,
    sheets: [
      {
        name: sheetName,
        rowCount: flattenedRows.length,
        headers,
      },
    ],
    totalRows: flattenedRows.length,
    flattenedRows,
  };
}

/**
 * Inspects a spreadsheet without staging any rows.
 * Returns worksheet metadata, auto-detected header row, and top-row previews.
 */
export async function inspectSpreadsheet(buffer: Buffer, fileName: string): Promise<InspectResult> {
  const { format } = validateFileBasics({
    name: fileName,
    size: buffer.length,
    type: "",
  });

  if (format === "csv") {
    const rawRows = parseCsvContent(buffer);
    const nonEmptyRows: PreviewRow[] = [];

    for (let i = 0; i < rawRows.length; i++) {
      const cells = rawRows[i].map((c) => (c !== undefined && c !== null ? String(c) : ""));
      if (isNonEmptyCells(cells)) {
        nonEmptyRows.push({ rowNumber: i + 1, cells: trimTrailingEmptyCells(cells) });
      }
    }

    if (nonEmptyRows.length === 0) {
      throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
    }

    const detectedHeaderRow = nonEmptyRows[0].rowNumber;
    const headers = normalizeHeaderCells(nonEmptyRows[0].cells, false);

    return {
      fileName,
      fileSize: buffer.length,
      fileType: "csv",
      sheets: [
        {
          name: "default",
          estimatedRowCount: Math.max(0, nonEmptyRows.length - 1),
          detectedHeaderRow,
          headers,
          previewRows: nonEmptyRows.slice(0, PREVIEW_ROW_LIMIT),
        },
      ],
    };
  }

  const workbook = await loadValidatedWorkbook(buffer);
  const sheets: InspectSheetSummary[] = [];

  for (const worksheet of workbook.worksheets) {
    const sheetName = worksheet.name || `Sheet_${sheets.length + 1}`;
    const nonEmptyRows: PreviewRow[] = [];
    let nonEmptyCount = 0;

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells = extractExcelRowCells(row);
      if (isNonEmptyCells(cells)) {
        nonEmptyCount++;
        if (nonEmptyRows.length < PREVIEW_ROW_LIMIT) {
          nonEmptyRows.push({ rowNumber, cells: trimTrailingEmptyCells(cells) });
        }
      }
    });

    if (nonEmptyCount > 0) {
      const detectedHeaderRow = nonEmptyRows[0].rowNumber;
      const headers = normalizeHeaderCells(nonEmptyRows[0].cells, false);
      sheets.push({
        name: sheetName,
        estimatedRowCount: Math.max(0, nonEmptyCount - 1),
        detectedHeaderRow,
        headers,
        previewRows: nonEmptyRows,
      });
    }
  }

  if (sheets.length === 0) {
    throw new AppError("Excel workbook contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }

  return {
    fileName,
    fileSize: buffer.length,
    fileType: "xlsx",
    sheets,
  };
}

/**
 * Unified parsing entry point for uploaded spreadsheets.
 */
export async function parseSpreadsheetComplete(
  buffer: Buffer,
  fileName: string,
  options?: ParseSpreadsheetOptions
): Promise<ParseResult> {
  const { format } = validateFileBasics({
    name: fileName,
    size: buffer.length,
    type: "",
  });

  if (format === "csv") {
    return parseCsvBuffer(buffer, fileName, options);
  } else {
    return await parseXlsxBuffer(buffer, fileName, options);
  }
}
