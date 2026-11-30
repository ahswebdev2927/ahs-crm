import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateFileBasics,
  validateXlsxArchive,
  canonicalJsonStringify,
  escapeFormulaInjection,
} from "./file-validator.service";

function hasErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "errorCode" in err &&
    (err as { errorCode: unknown }).errorCode === code
  );
}

describe("Phase 1.1 - File Validator Service Unit Tests", () => {
  describe("validateFileBasics", () => {
    it("accepts a valid CSV file within 5 MB", () => {
      const result = validateFileBasics({
        name: "leads_november.csv",
        size: 1024 * 1024, // 1 MB
        type: "text/csv",
      });
      assert.equal(result.format, "csv");
      assert.equal(result.extension, ".csv");
    });

    it("accepts a valid XLSX file within 5 MB", () => {
      const result = validateFileBasics({
        name: "campaign_leads.xlsx",
        size: 3 * 1024 * 1024, // 3 MB
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      assert.equal(result.format, "xlsx");
      assert.equal(result.extension, ".xlsx");
    });

    it("rejects an empty 0-byte file with EMPTY_FILE code", () => {
      assert.throws(
        () => {
          validateFileBasics({
            name: "empty.csv",
            size: 0,
            type: "text/csv",
          });
        },
        (err: unknown) => hasErrorCode(err, "EMPTY_FILE")
      );
    });

    it("rejects files exceeding 5 MB limit with FILE_TOO_LARGE code", () => {
      assert.throws(
        () => {
          validateFileBasics({
            name: "giant_export.csv",
            size: 5 * 1024 * 1024 + 1, // 5 MB + 1 byte
            type: "text/csv",
          });
        },
        (err: unknown) => hasErrorCode(err, "FILE_TOO_LARGE")
      );
    });

    it("rejects unsupported extensions (.xls, .pdf, .exe) with INVALID_EXTENSION", () => {
      assert.throws(
        () => {
          validateFileBasics({
            name: "legacy.xls",
            size: 1000,
            type: "application/vnd.ms-excel",
          });
        },
        (err: unknown) => hasErrorCode(err, "INVALID_EXTENSION")
      );

      assert.throws(
        () => {
          validateFileBasics({
            name: "document.pdf",
            size: 1000,
            type: "application/pdf",
          });
        },
        (err: unknown) => hasErrorCode(err, "INVALID_EXTENSION")
      );
    });

    it("rejects invalid MIME types with INVALID_MIME_TYPE", () => {
      assert.throws(
        () => {
          validateFileBasics({
            name: "leads.csv",
            size: 1000,
            type: "application/x-msdownload",
          });
        },
        (err: unknown) => hasErrorCode(err, "INVALID_MIME_TYPE")
      );
    });
  });

  describe("validateXlsxArchive", () => {
    it("rejects corrupted or non-PKZip buffers with INVALID_XLSX_SIGNATURE", () => {
      const fakeBuffer = Buffer.from("NOT_A_ZIP_HEADER");
      assert.throws(
        () => validateXlsxArchive(fakeBuffer),
        (err: unknown) => hasErrorCode(err, "INVALID_XLSX_SIGNATURE")
      );
    });

    it("rejects buffers smaller than 4 bytes", () => {
      const tinyBuffer = Buffer.from([0x50, 0x4b]);
      assert.throws(
        () => validateXlsxArchive(tinyBuffer),
        (err: unknown) => hasErrorCode(err, "INVALID_FILE_CONTENT")
      );
    });
  });

  describe("canonicalJsonStringify", () => {
    it("produces identical JSON strings for objects with different key orders", () => {
      const obj1 = { name: "Alice", phone: "+919876543210", email: "alice@example.com" };
      const obj2 = { email: "alice@example.com", name: "Alice", phone: "+919876543210" };

      const json1 = canonicalJsonStringify(obj1);
      const json2 = canonicalJsonStringify(obj2);

      assert.equal(json1, json2);
      assert.equal(json1, '{"email":"alice@example.com","name":"Alice","phone":"+919876543210"}');
    });

    it("handles nested objects with deterministic sorting", () => {
      const nested1 = { z: 1, a: { b: 2, a: 1 } };
      const nested2 = { a: { a: 1, b: 2 }, z: 1 };

      assert.equal(canonicalJsonStringify(nested1), canonicalJsonStringify(nested2));
    });
  });

  describe("escapeFormulaInjection", () => {
    it("prepends single quote on dangerous formula prefixes (=, +, -, @)", () => {
      assert.equal(escapeFormulaInjection("=SUM(A1:A10)"), "'=SUM(A1:A10)");
      assert.equal(escapeFormulaInjection("+919876543210"), "'+919876543210");
      assert.equal(escapeFormulaInjection("-500"), "'-500");
      assert.equal(escapeFormulaInjection("@mention"), "'@mention");
    });

    it("leaves safe text unchanged", () => {
      assert.equal(escapeFormulaInjection("Acme Corp"), "Acme Corp");
      assert.equal(escapeFormulaInjection("alice@example.com"), "alice@example.com");
      assert.equal(escapeFormulaInjection(100), "100");
      assert.equal(escapeFormulaInjection(""), "");
    });
  });
});
