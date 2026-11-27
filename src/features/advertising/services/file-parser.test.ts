import { describe, it } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { inspectSpreadsheet, parseSpreadsheetComplete } from "./file-parser.service";

describe("Phase 1.1 & 1.2 - File Parser Service Unit Tests", () => {
  describe("CSV Parsing", () => {
    it("parses valid CSV, retains 1-based line numbers, and excludes header from row count", async () => {
      const csv = "Full Name,Phone,Email\nRahul Sharma,+919876543210,rahul@example.com\nPriya Patel,+919876543211,priya@example.com\n";
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "test_leads.csv");

      assert.equal(result.fileType, "csv");
      assert.equal(result.selectedSheet, "default");
      assert.equal(result.headerRowNumber, 1);
      assert.equal(result.totalRows, 2, "Must contain exactly 2 data rows");
      assert.equal(result.sheets.length, 1);
      assert.deepEqual(result.sheets[0].headers, ["Full Name", "Phone", "Email"]);

      assert.equal(result.flattenedRows[0].rowNumber, 2);
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "Rahul Sharma");
      assert.equal(result.flattenedRows[0].rawData["Phone"], "+919876543210");

      assert.equal(result.flattenedRows[1].rowNumber, 3);
      assert.equal(result.flattenedRows[1].rawData["Full Name"], "Priya Patel");
    });

    it("parses quoted values, escaped quotes, embedded newlines, UTF-8 BOM, and Unicode text", async () => {
      const csvWithBom =
        '\uFEFF"Full Name","Phone","Notes"\n' +
        '"आरव शर्मा, Jr.","+919876543210","Interested in ""Solar Panel""\nCall after 5 PM"\n';
      const buffer = Buffer.from(csvWithBom, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "utf8_bom_quoted.csv");

      assert.deepEqual(result.sheets[0].headers, ["Full Name", "Phone", "Notes"]);
      assert.equal(result.totalRows, 1);
      assert.equal(result.flattenedRows[0].rowNumber, 2);
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "आरव शर्मा, Jr.");
      assert.equal(
        result.flattenedRows[0].rawData["Notes"],
        'Interested in "Solar Panel"\nCall after 5 PM'
      );
    });

    it("filters out completely empty rows in CSV while preserving physical line numbers", async () => {
      const csv = "Full Name,Phone\nAlice,+911111111111\n   ,   \n\nBob,+912222222222\n";
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "leads_with_empty_lines.csv");
      assert.equal(result.totalRows, 2);
      assert.equal(result.flattenedRows[0].rowNumber, 2);
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "Alice");
      assert.equal(result.flattenedRows[1].rowNumber, 5);
      assert.equal(result.flattenedRows[1].rawData["Full Name"], "Bob");
    });

    it("auto-skips leading empty rows and supports explicit headerRowNumber override", async () => {
      const csv = "\nCampaign Report 2026\nName,Phone,City\nAnanya,+919888888888,Pune\n";
      const buffer = Buffer.from(csv, "utf-8");

      const result = await parseSpreadsheetComplete(buffer, "banner_row.csv", {
        headerRowNumber: 3,
      });

      assert.equal(result.headerRowNumber, 3);
      assert.deepEqual(result.sheets[0].headers, ["Name", "Phone", "City"]);
      assert.equal(result.totalRows, 1);
      assert.equal(result.flattenedRows[0].rowNumber, 4);
      assert.equal(result.flattenedRows[0].rawData["City"], "Pune");
    });

    it("rejects duplicate headers (case-insensitive trimmed) with DUPLICATE_HEADERS", async () => {
      const csv = "Full Name,Phone, phone \nRahul,+919876543210,+919876543211\n";
      const buffer = Buffer.from(csv, "utf-8");

      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "dup_headers.csv");
        },
        (err: { errorCode?: string }) => err.errorCode === "DUPLICATE_HEADERS"
      );
    });

    it("pads missing trailing cells and rejects extra non-empty columns with COLUMN_COUNT_MISMATCH", async () => {
      const validShortRowCsv = "Name,Phone,Email\nKiran,+919111111111\n";
      const validResult = await parseSpreadsheetComplete(Buffer.from(validShortRowCsv, "utf-8"), "short.csv");
      assert.equal(validResult.flattenedRows[0].rawData["Email"], "");

      const extraColCsv = "Name,Phone\nKiran,+919111111111,unexpected_extra_value\n";
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(Buffer.from(extraColCsv, "utf-8"), "extra_col.csv");
        },
        (err: { errorCode?: string; message?: string }) =>
          err.errorCode === "COLUMN_COUNT_MISMATCH" && Boolean(err.message?.includes("Row 2"))
      );
    });

    it("rejects malformed CSV quotes and invalid UTF-8 / null-byte payloads", async () => {
      const unclosedQuoteCsv = 'Name,Phone\n"Unclosed Name,+919876543210\n';
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(Buffer.from(unclosedQuoteCsv, "utf-8"), "bad_quotes.csv");
        },
        (err: { errorCode?: string }) => err.errorCode === "CSV_PARSE_ERROR"
      );

      const nullByteBuffer = Buffer.from("Name,Phone\x00\nTest,123", "utf-8");
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(nullByteBuffer, "binary.csv");
        },
        (err: { errorCode?: string }) => err.errorCode === "MALFORMED_CSV_ENCODING"
      );

      const invalidUtf8Buffer = Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0xff, 0xfe, 0x0a, 0x41]);
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(invalidUtf8Buffer, "latin1_invalid.csv");
        },
        (err: { errorCode?: string }) => err.errorCode === "INVALID_UTF8_ENCODING"
      );
    });

    it("rejects header-only CSV with EMPTY_DATA_ROWS", async () => {
      const csv = "Full Name,Phone,Email\n";
      const buffer = Buffer.from(csv, "utf-8");

      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "empty_data.csv");
        },
        (err: { errorCode?: string }) => err.errorCode === "EMPTY_DATA_ROWS"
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
        (err: { errorCode?: string }) => err.errorCode === "ROW_LIMIT_EXCEEDED"
      );
    });
  });

  describe("XLSX Inspection & Single-Worksheet Selection", () => {
    it("inspects multi-sheet workbook without staging and parses ONLY the selected worksheet", async () => {
      const workbook = new ExcelJS.Workbook();

      const sheet1 = workbook.addWorksheet("Campaign_Alpha");
      sheet1.addRow(["Customer Name", "Contact"]);
      sheet1.addRow(["Alpha User 1", "+919111111111"]);
      sheet1.addRow(["Alpha User 2", "+919222222222"]);
      sheet1.addRow(["Alpha User 3", "+919333333333"]);

      const sheet2 = workbook.addWorksheet("Campaign_Beta");
      sheet2.addRow(["Customer Name", "Contact"]);
      sheet2.addRow(["Beta User 1", "+919444444444"]);
      sheet2.addRow(["Beta User 2", "+919555555555"]);

      const uint8 = await workbook.xlsx.writeBuffer();
      const buffer = Buffer.from(uint8);

      // 1. Inspect returns metadata for both sheets
      const inspectResult = await inspectSpreadsheet(buffer, "multi_campaign.xlsx");
      assert.equal(inspectResult.fileType, "xlsx");
      assert.equal(inspectResult.sheets.length, 2);
      assert.equal(inspectResult.sheets[0].name, "Campaign_Alpha");
      assert.equal(inspectResult.sheets[0].estimatedRowCount, 3);
      assert.equal(inspectResult.sheets[1].name, "Campaign_Beta");
      assert.equal(inspectResult.sheets[1].estimatedRowCount, 2);

      // 2. Calling parseSpreadsheetComplete without selectedSheet on multi-sheet workbook is rejected
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "multi_campaign.xlsx");
        },
        (err: { errorCode?: string }) => err.errorCode === "WORKSHEET_SELECTION_REQUIRED"
      );

      // 3. Selecting Campaign_Beta stages ONLY Campaign_Beta rows
      const parsedBeta = await parseSpreadsheetComplete(buffer, "multi_campaign.xlsx", {
        selectedSheet: "Campaign_Beta",
      });
      assert.equal(parsedBeta.selectedSheet, "Campaign_Beta");
      assert.equal(parsedBeta.totalRows, 2);
      assert.equal(parsedBeta.flattenedRows[0].sheetName, "Campaign_Beta");
      assert.equal(parsedBeta.flattenedRows[0].rowNumber, 2);
      assert.equal(parsedBeta.flattenedRows[0].rawData["Customer Name"], "Beta User 1");

      // 4. Unknown worksheet name is rejected
      await assert.rejects(
        async () => {
          await parseSpreadsheetComplete(buffer, "multi_campaign.xlsx", {
            selectedSheet: "NonExistentSheet",
          });
        },
        (err: { errorCode?: string }) => err.errorCode === "WORKSHEET_NOT_FOUND"
      );
    });

    it("preserves sparse column alignment and extracts rich-text and formula cell values", async () => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Leads");
      // Empty col A, headers in col B and col C
      sheet.getRow(2).values = [undefined, "Full Name", "Phone"];
      sheet.getRow(3).getCell(2).value = {
        richText: [{ text: "Rohan " }, { text: "Mehta" }],
      };
      sheet.getRow(3).getCell(3).value = {
        formula: '"+" & "919876543210"',
        result: "+919876543210",
      };

      const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
      const result = await parseSpreadsheetComplete(buffer, "sparse_richtext.xlsx");

      assert.equal(result.headerRowNumber, 2);
      assert.deepEqual(result.sheets[0].headers, ["Column_1", "Full Name", "Phone"]);
      assert.equal(result.flattenedRows[0].rowNumber, 3);
      assert.equal(result.flattenedRows[0].rawData["Full Name"], "Rohan Mehta");
      assert.equal(result.flattenedRows[0].rawData["Phone"], "+919876543210");
    });
  });
});
