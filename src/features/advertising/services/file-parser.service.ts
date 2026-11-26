import Papa from "papaparse";
import ExcelJS from "exceljs";
import { AppError } from "@/lib/errors/AppError";
import { FILE_UPLOAD_CONFIG } from "../constants";
import { validateFileBasics, validateXlsxArchive } from "./file-validator.service";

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
  sheets: SheetSummary[];
  totalRows: number;
  flattenedRows: FlatStagingRow[];
}

/**
 * Checks whether an extracted row object contains any non-empty cell values.
 */
function isNonEmptyRow(row: Record<string, string>): boolean {
  return Object.values(row).some((val) => val !== null && val !== undefined && String(val).trim() !== "");
}

/**
 * Parses CSV buffer into structured rows and sheet summaries.
 */
function parseCsvBuffer(buffer: Buffer, fileName: string): ParseResult {
  const content = buffer.toString("utf-8");
  const parsed = Papa.parse<string[]>(content, {
    skipEmptyLines: "greedy",
  });

  if (parsed.errors && parsed.errors.length > 0) {
    const fatal = parsed.errors.find((err) => err.type === "Delimiter" || err.code === "UndetectableDelimiter");
    if (fatal) {
      throw new AppError(`Failed to parse CSV file: ${fatal.message}`, 400, "CSV_PARSE_ERROR");
    }
  }

  const rawRows = parsed.data;
  if (!rawRows || rawRows.length === 0) {
    throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }

  // Row 1 is header
  const rawHeaders = rawRows[0] || [];
  const headers = rawHeaders.map((h, i) => (h && h.trim() ? h.trim() : `Column_${i + 1}`));

  if (headers.length === 0) {
    throw new AppError("No headers detected in the CSV spreadsheet.", 400, "EMPTY_HEADERS");
  }

  const flattenedRows: FlatStagingRow[] = [];

  // Data rows start from line 2 (index 1)
  for (let i = 1; i < rawRows.length; i++) {
    const rowCells = rawRows[i];
    if (!rowCells || rowCells.length === 0) continue;

    const rowObj: Record<string, string> = {};
    headers.forEach((header, colIdx) => {
      rowObj[header] = rowCells[colIdx] !== undefined ? String(rowCells[colIdx]) : "";
    });

    if (isNonEmptyRow(rowObj)) {
      flattenedRows.push({
        sheetName: "default",
        rowNumber: i + 1, // 1-based original row number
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
 * Parses XLSX buffer into structured rows and sheet summaries across all worksheets.
 */
async function parseXlsxBuffer(buffer: Buffer, fileName: string): Promise<ParseResult> {
  // 1. Enforce deep ZIP archive security before loading into ExcelJS
  validateXlsxArchive(buffer);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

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

  const sheets: SheetSummary[] = [];
  const flattenedRows: FlatStagingRow[] = [];
  let totalPopulatedCells = 0;

  for (const worksheet of workbook.worksheets) {
    const sheetName = worksheet.name || `Sheet_${sheets.length + 1}`;
    let headers: string[] = [];
    let sheetDataRowCount = 0;
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (headers.length === 0) {
        const rawHeaders: string[] = [];
        row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
          const val = cell.text ? cell.text.trim() : (cell.value ? String(cell.value).trim() : "");
          rawHeaders[colNumber - 1] = val || `Column_${colNumber}`;
        });
        headers = rawHeaders.filter((h) => h !== undefined);
        return;
      }

      // Subsequent rows are data rows
      const rowObj: Record<string, string> = {};
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        totalPopulatedCells++;
        const headerKey = headers[colNumber - 1] || `Column_${colNumber}`;
        const cellText = cell.text !== undefined && cell.text !== null ? cell.text : (cell.value !== null && cell.value !== undefined ? String(cell.value) : "");
        rowObj[headerKey] = cellText;
      });

      if (isNonEmptyRow(rowObj)) {
        sheetDataRowCount++;
        flattenedRows.push({
          sheetName,
          rowNumber,
          rawData: rowObj,
        });
      }
    });

    if (headers.length > 0) {
      sheets.push({
        name: sheetName,
        rowCount: sheetDataRowCount,
        headers,
      });
    }
  }

  if (totalPopulatedCells > FILE_UPLOAD_CONFIG.MAX_TOTAL_CELLS) {
    throw new AppError(
      `Workbook contains ${totalPopulatedCells} populated cells, exceeding maximum safety limit of ${FILE_UPLOAD_CONFIG.MAX_TOTAL_CELLS}.`,
      400,
      "TOTAL_CELLS_LIMIT_EXCEEDED"
    );
  }

  if (flattenedRows.length === 0) {
    throw new AppError("Spreadsheet contains zero usable data rows.", 400, "EMPTY_DATA_ROWS");
  }

  if (flattenedRows.length > FILE_UPLOAD_CONFIG.MAX_ROW_COUNT) {
    throw new AppError(
      `Spreadsheet contains ${flattenedRows.length} data rows across all sheets, exceeding the maximum limit of ${FILE_UPLOAD_CONFIG.MAX_ROW_COUNT} rows.`,
      400,
      "ROW_LIMIT_EXCEEDED"
    );
  }

  return {
    fileName,
    fileSize: buffer.length,
    fileType: "xlsx",
    sheets,
    totalRows: flattenedRows.length,
    flattenedRows,
  };
}

/**
 * Unified parsing entry point for uploaded spreadsheets.
 */
export async function parseSpreadsheetComplete(buffer: Buffer, fileName: string): Promise<ParseResult> {
  const { format } = validateFileBasics({
    name: fileName,
    size: buffer.length,
    type: "",
  });

  if (format === "csv") {
    return parseCsvBuffer(buffer, fileName);
  } else {
    return await parseXlsxBuffer(buffer, fileName);
  }
}
