import { describe, it } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { parseSpreadsheetComplete } from "./file-parser.service";

describe("Phase 1.1 - File Parser Service Unit Tests", () => {
  describe("CSV Parsing", () => {
    it("parses valid CSV, retains 1-based line numbers, and excludes header from row count", async () => {
      const csv = "Full Name,Phone,Email\nRahul Sharma,+919876543210,rahul@example.com\nPriya Patel,+919876543211,priya@example.com\n";
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "test_leads.csv");

      assert.equal(result.fileType, "csv");
      assert.equal(result.totalRows, 2, "Must contain exactly 2 data rows");
      assert.equal(result.sheets.length, 1);
      assert.deepEqual(result.sheets[0].headers, ["Full Name", "Phone", "Email"]);

      // Verify row numbering starts at row 2
      assert.equal(result.flattenedRows[0].rowNumber, 2);
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "Rahul Sharma");
      assert.equal(result.flattenedRows[0].rawData["Phone"], "+919876543210");

      assert.equal(result.flattenedRows[1].rowNumber, 3);
      assert.equal(result.flattenedRows[1].rawData["Full Name"], "Priya Patel");
    });

    it("filters out completely empty rows in CSV", async () => {
      const csv = "Full Name,Phone\nAlice,+911111111111\n   ,   \n\nBob,+912222222222\n";
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "leads_with_empty_lines.csv");
      assert.equal(result.totalRows, 2, "Must skip empty lines and only count 2 valid data rows");
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "Alice");
      assert.equal(result.flattenedRows[1].rawData["Full Name"], "Bob");
    });

    it("rejects header-only CSV with EMPTY_DATA_ROWS", async () => {
      const csv = "Full Name,Phone,Email\n";
      const buffer = Buffer.from(csv, "utf-8");

      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "empty_data.csv");
        },
        (err: any) => err.errorCode === "EMPTY_DATA_ROWS"
      );
    });

    it("boundary test: accepts exactly 1,100 data rows", async () => {
      const rows: string[] = ["Name,Phone,City"];
      for (let i = 1; i <= 1100; i++) {
        rows.push(`Lead ${i},+91900000${String(i).padStart(4, "0")},City ${i}`);
      }
      const csv = rows.join("\n");
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "1100_rows.csv");
      assert.equal(result.totalRows, 1100);
      assert.equal(result.flattenedRows.length, 1100);
    });

    it("boundary test: rejects 1,101 data rows with ROW_LIMIT_EXCEEDED", async () => {
      const rows: string[] = ["Name,Phone,City"];
      for (let i = 1; i <= 1101; i++) {
        rows.push(`Lead ${i},+91900000${String(i).padStart(4, "0")},City ${i}`);
      }
      const csv = rows.join("\n");
      const buffer = Buffer.from(csv, "utf-8");

      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "1101_rows.csv");
        },
        (err: any) => err.errorCode === "ROW_LIMIT_EXCEEDED"
      );
    });
  });

  describe("XLSX Parsing & Multi-Sheet Flattening", () => {
    it("parses multi-sheet workbook and flattens into single sequence with sheet identifiers", async () => {
      const workbook = new ExcelJS.Workbook();

      // Sheet 1: 3 rows
      const sheet1 = workbook.addWorksheet("Campaign_Alpha");
      sheet1.addRow(["Customer Name", "Contact"]);
      sheet1.addRow(["Alpha User 1", "+919111111111"]);
      sheet1.addRow(["Alpha User 2", "+919222222222"]);
      sheet1.addRow(["Alpha User 3", "+919333333333"]);

      // Sheet 2: 2 rows
      const sheet2 = workbook.addWorksheet("Campaign_Beta");
      sheet2.addRow(["Customer Name", "Contact"]);
      sheet2.addRow(["Beta User 1", "+919444444444"]);
      sheet2.addRow(["Beta User 2", "+919555555555"]);

      const uint8 = await workbook.xlsx.writeBuffer();
      const buffer = Buffer.from(uint8);

      const result = await parseSpreadsheetComplete(buffer, "multi_campaign.xlsx");

      assert.equal(result.fileType, "xlsx");
      assert.equal(result.totalRows, 5, "Total data rows across all sheets must be 5");
      assert.equal(result.sheets.length, 2);

      assert.equal(result.sheets[0].name, "Campaign_Alpha");
      assert.equal(result.sheets[0].rowCount, 3);
      assert.equal(result.sheets[1].name, "Campaign_Beta");
      assert.equal(result.sheets[1].rowCount, 2);

      // Check flattened records preserve worksheet name and row number
      assert.equal(result.flattenedRows[0].sheetName, "Campaign_Alpha");
      assert.equal(result.flattenedRows[0].rowNumber, 2);
      assert.equal(result.flattenedRows[0].rawData["Customer Name"], "Alpha User 1");

      assert.equal(result.flattenedRows[3].sheetName, "Campaign_Beta");
      assert.equal(result.flattenedRows[3].rowNumber, 2);
      assert.equal(result.flattenedRows[3].rawData["Customer Name"], "Beta User 1");
    });
  });
});
