import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeDispositionSummary,
  DEFAULT_IMPORT_RULES,
  parseImportRules,
  resolveRowDisposition,
} from "./import-rules.service";
import type { RowValidationIssue } from "../schemas/import-preview.schema";

describe("import-rules.service", () => {
  it("parses valid import rules JSON and falls back to defaults on invalid/null input", () => {
    assert.deepEqual(parseImportRules(null), DEFAULT_IMPORT_RULES);
    assert.deepEqual(parseImportRules("not-json"), DEFAULT_IMPORT_RULES);
    assert.deepEqual(parseImportRules(JSON.stringify({ possibleDuplicateAction: "invalid" })), DEFAULT_IMPORT_RULES);

    const parsed = parseImportRules(
      JSON.stringify({
        repeatedExternalIdAction: "skip",
        inFileDuplicateAction: "skip",
        possibleDuplicateAction: "skip",
        overwriteExistingLeads: false,
      })
    );
    assert.equal(parsed.possibleDuplicateAction, "skip");
  });

  it("resolves dispositions according to precedence and possibleDuplicateAction", () => {
    const crmMatchIssue: RowValidationIssue[] = [
      {
        code: "EXISTING_CRM_DUPLICATE",
        field: "phone",
        severity: "duplicate",
        message: "Possible duplicate",
        metadata: { duplicateSource: "crm_lead", matchedField: "phone" },
      },
    ];
    const inFileIssue: RowValidationIssue[] = [
      {
        code: "IN_FILE_DUPLICATE_PHONE",
        field: "phone",
        severity: "duplicate",
        message: "In-file duplicate",
        metadata: { duplicateSource: "in_file", matchedField: "phone", firstRowNumber: 2 },
      },
    ];
    const incomingIssue: RowValidationIssue[] = [
      {
        code: "EXISTING_INCOMING_DUPLICATE",
        field: "externalLeadId",
        severity: "duplicate",
        message: "Repeated submission",
        metadata: { duplicateSource: "incoming_lead", matchedField: "externalLeadId" },
      },
    ];

    // valid / warning -> import
    assert.equal(resolveRowDisposition("valid", [], DEFAULT_IMPORT_RULES), "import");
    assert.equal(resolveRowDisposition("warning", [], DEFAULT_IMPORT_RULES), "import");

    // invalid -> reject
    assert.equal(resolveRowDisposition("invalid", [], DEFAULT_IMPORT_RULES), "reject");

    // hard duplicates -> always skip
    assert.equal(resolveRowDisposition("duplicate", inFileIssue, DEFAULT_IMPORT_RULES), "skip");
    assert.equal(resolveRowDisposition("duplicate", incomingIssue, DEFAULT_IMPORT_RULES), "skip");

    // combined in-file + crm_lead -> hard duplicate wins -> skip
    assert.equal(
      resolveRowDisposition("duplicate", [...inFileIssue, ...crmMatchIssue], DEFAULT_IMPORT_RULES),
      "skip"
    );

    // crm_lead only -> flag by default, skip when rule is "skip"
    assert.equal(resolveRowDisposition("duplicate", crmMatchIssue, DEFAULT_IMPORT_RULES), "flag");
    assert.equal(
      resolveRowDisposition("duplicate", crmMatchIssue, {
        ...DEFAULT_IMPORT_RULES,
        possibleDuplicateAction: "skip",
      }),
      "skip"
    );
  });

  it("computes 4-way disposition summary accurately", () => {
    const summary = computeDispositionSummary([
      "import",
      "import",
      "flag",
      "skip",
      "skip",
      "reject",
    ]);
    assert.deepEqual(summary, {
      willImport: 2,
      willFlag: 1,
      willSkip: 2,
      willReject: 1,
    });
  });
});
