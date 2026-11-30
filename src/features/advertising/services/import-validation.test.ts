import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isValidNormalizedPhone,
  validateImportBatchRows,
  type CampaignValidationLookup,
} from "./import-validation.service";
import type { ColumnMappingConfig } from "../schemas/column-mapping.schema";
import type { BatchDuplicateContext } from "./lead-deduplication.service";

const baseMapping: ColumnMappingConfig = {
  mappings: {
    "Full Name": "name",
    Phone: "phone",
    Email: "email",
    Priority: "priority",
    Campaign: "campaignName",
    "External ID": "externalLeadId",
  },
};

function emptyDuplicateContext(): BatchDuplicateContext {
  return {
    phoneToLead: new Map(),
    emailToLead: new Map(),
    externalIdToIncoming: new Map(),
  };
}

function emptyCampaignLookup(): CampaignValidationLookup {
  return {
    byLowerName: new Map(),
  };
}

describe("import-validation.service", () => {
  it("validates 10-digit Indian mobile and E.164 international phone numbers", () => {
    assert.equal(isValidNormalizedPhone("9876543210"), true);
    assert.equal(isValidNormalizedPhone("+14155552671"), true);
    assert.equal(isValidNormalizedPhone("12345"), false);
    assert.equal(isValidNormalizedPhone("5123456789"), false);
    assert.equal(isValidNormalizedPhone("not-a-phone"), false);
    assert.equal(isValidNormalizedPhone(null), false);
  });

  it("marks valid rows, missing name/phone, and invalid email accurately", () => {
    const { results, summary } = validateImportBatchRows({
      rows: [
        {
          id: "r1",
          rowNumber: 2,
          sheetName: "default",
          rawData: { "Full Name": "Aarav Mehta", Phone: "+91 98765-43210", Email: "aarav@example.com" },
        },
        {
          id: "r2",
          rowNumber: 3,
          sheetName: "default",
          rawData: { "Full Name": "A", Phone: "9876543211", Email: "bad-email" },
        },
        {
          id: "r3",
          rowNumber: 4,
          sheetName: "default",
          rawData: { "Full Name": "Priya Nair", Phone: "123", Email: "" },
        },
      ],
      mappingConfig: baseMapping,
      platform: "csv",
      duplicateContext: emptyDuplicateContext(),
      campaignLookup: emptyCampaignLookup(),
    });

    assert.equal(results[0].validationStatus, "valid");
    assert.equal(results[0].issues.length, 0);

    assert.equal(results[1].validationStatus, "invalid");
    assert.ok(results[1].issues.some((i) => i.code === "MISSING_OR_SHORT_NAME"));
    assert.ok(results[1].issues.some((i) => i.code === "INVALID_EMAIL"));

    assert.equal(results[2].validationStatus, "invalid");
    assert.ok(results[2].issues.some((i) => i.code === "INVALID_PHONE"));

    assert.equal(summary.validCount, 1);
    assert.equal(summary.invalidCount, 2);
    assert.equal(summary.importableCount, 1);
  });

  it("classifies invalid email with valid name & phone as warning (Allow by default, Reject when configured)", () => {
    const allowedRun = validateImportBatchRows({
      rows: [
        {
          id: "r-email-warn",
          rowNumber: 2,
          sheetName: "default",
          rawData: { "Full Name": "Valid Name", Phone: "9876543219", Email: "not-an-email" },
        },
      ],
      mappingConfig: baseMapping,
      platform: "csv",
      duplicateContext: emptyDuplicateContext(),
      campaignLookup: emptyCampaignLookup(),
      importRules: {
        repeatedExternalIdAction: "skip",
        inFileDuplicateAction: "skip",
        possibleDuplicateAction: "flag_and_log_activity",
        nonCriticalValidationAction: "allow",
        overwriteExistingLeads: false,
      },
    });
    assert.equal(allowedRun.results[0].validationStatus, "warning");
    assert.equal(allowedRun.results[0].disposition, "import");
    assert.equal(allowedRun.summary.invalidCount, 0);
    assert.equal(allowedRun.summary.warningCount, 1);

    const rejectedRun = validateImportBatchRows({
      rows: [
        {
          id: "r-email-warn",
          rowNumber: 2,
          sheetName: "default",
          rawData: { "Full Name": "Valid Name", Phone: "9876543219", Email: "not-an-email" },
        },
      ],
      mappingConfig: baseMapping,
      platform: "csv",
      duplicateContext: emptyDuplicateContext(),
      campaignLookup: emptyCampaignLookup(),
      importRules: {
        repeatedExternalIdAction: "skip",
        inFileDuplicateAction: "skip",
        possibleDuplicateAction: "flag_and_log_activity",
        nonCriticalValidationAction: "reject",
        overwriteExistingLeads: false,
      },
    });
    assert.equal(rejectedRun.results[0].validationStatus, "warning");
    assert.equal(rejectedRun.results[0].disposition, "reject");
    assert.equal(rejectedRun.summary.importableCount, 0);
  });

  it("marks unsupported priority and unmatched/inactive campaign as warning without mutating original value", () => {
    const campaignLookup: CampaignValidationLookup = {
      byLowerName: new Map([
        ["diwali sale", { id: "c1", name: "Diwali Sale", hasActiveAssignment: false }],
        ["summer promo", { id: "c2", name: "Summer Promo", hasActiveAssignment: true }],
      ]),
    };

    const { results, summary } = validateImportBatchRows({
      rows: [
        {
          id: "r1",
          rowNumber: 2,
          sheetName: "default",
          rawData: {
            "Full Name": "Kiran Rao",
            Phone: "9876500001",
            Priority: "Urgent",
            Campaign: "DIWALI SALE",
          },
        },
        {
          id: "r2",
          rowNumber: 3,
          sheetName: "default",
          rawData: {
            "Full Name": "Neha Kapoor",
            Phone: "9876500002",
            Priority: "HIGH",
            Campaign: "Unknown Campaign",
          },
        },
        {
          id: "r3",
          rowNumber: 4,
          sheetName: "default",
          rawData: {
            "Full Name": "Vikram Shah",
            Phone: "9876500003",
            Priority: "medium",
            Campaign: "summer promo",
          },
        },
      ],
      mappingConfig: baseMapping,
      platform: "excel",
      duplicateContext: emptyDuplicateContext(),
      campaignLookup,
    });

    assert.equal(results[0].validationStatus, "warning");
    assert.equal(results[0].mapped.priority, "Urgent");
    assert.ok(results[0].issues.some((i) => i.code === "UNSUPPORTED_PRIORITY" && i.originalValue === "Urgent"));
    assert.ok(results[0].issues.some((i) => i.code === "CAMPAIGN_NO_ACTIVE_ASSIGNMENT"));

    assert.equal(results[1].validationStatus, "warning");
    assert.ok(results[1].issues.some((i) => i.code === "UNMATCHED_CAMPAIGN" && i.originalValue === "Unknown Campaign"));

    assert.equal(results[2].validationStatus, "valid");
    assert.equal(summary.warningCount, 2);
    assert.equal(summary.validCount, 1);
    assert.equal(summary.importableCount, 3);
  });

  it("detects in-file and CRM duplicates and enforces precedence: invalid > duplicate > warning > valid", () => {
    const duplicateContext = emptyDuplicateContext();
    duplicateContext.phoneToLead.set("9876543299", { id: "lead-99", name: "Existing Lead" });

    const { results, summary } = validateImportBatchRows({
      rows: [
        {
          id: "r1",
          rowNumber: 2,
          sheetName: "default",
          rawData: { "Full Name": "First Row", Phone: "9876543210", Email: "dup@example.com" },
        },
        {
          id: "r2",
          rowNumber: 3,
          sheetName: "default",
          rawData: { "Full Name": "Second Row", Phone: "+91 9876543210", Priority: "Urgent" },
        },
        {
          id: "r3",
          rowNumber: 4,
          sheetName: "default",
          rawData: { "Full Name": "CRM Match", Phone: "9876543299" },
        },
        {
          id: "r4",
          rowNumber: 5,
          sheetName: "default",
          rawData: { "Full Name": "", Phone: "9876543299" }, // invalid AND crm duplicate -> invalid wins
        },
      ],
      mappingConfig: baseMapping,
      platform: "csv",
      duplicateContext,
      campaignLookup: emptyCampaignLookup(),
    });

    assert.equal(results[0].validationStatus, "valid");
    assert.equal(results[1].validationStatus, "duplicate");
    assert.ok(results[1].issues.some((i) => i.code === "IN_FILE_DUPLICATE_PHONE" && i.metadata?.firstRowNumber === 2));
    assert.equal(results[2].validationStatus, "duplicate");
    assert.ok(results[2].issues.some((i) => i.code === "EXISTING_CRM_DUPLICATE" && i.metadata?.existingLeadId === "lead-99"));
    assert.equal(results[3].validationStatus, "invalid");

    assert.equal(summary.validCount, 1);
    assert.equal(summary.duplicateCount, 2);
    assert.equal(summary.invalidCount, 1);
    assert.deepEqual(summary.dispositionSummary, {
      willImport: 1,
      willFlag: 1,
      willSkip: 1,
      willReject: 1,
    });
  });

  it("does not let an invalid row poison in-file duplicate detection and surfaces both in-file and CRM matches", () => {
    const duplicateContext = emptyDuplicateContext();
    duplicateContext.phoneToLead.set("9876543288", { id: "lead-88", name: "Existing CRM Lead" });

    const { results, summary } = validateImportBatchRows({
      rows: [
        {
          id: "r1",
          rowNumber: 2,
          sheetName: "default",
          rawData: { "Full Name": "", Phone: "9876543210" }, // invalid (missing name)
        },
        {
          id: "r2",
          rowNumber: 3,
          sheetName: "default",
          rawData: { "Full Name": "Valid After Invalid", Phone: "9876543210" }, // should be valid!
        },
        {
          id: "r3",
          rowNumber: 4,
          sheetName: "default",
          rawData: { "Full Name": "First CRM Match", Phone: "9876543288" }, // crm_lead only -> flag
        },
        {
          id: "r4",
          rowNumber: 5,
          sheetName: "default",
          rawData: { "Full Name": "Second CRM Match", Phone: "9876543288" }, // in_file AND crm_lead -> skip
        },
      ],
      mappingConfig: baseMapping,
      platform: "csv",
      duplicateContext,
      campaignLookup: emptyCampaignLookup(),
    });

    assert.equal(results[0].validationStatus, "invalid");
    assert.equal(results[0].disposition, "reject");

    assert.equal(results[1].validationStatus, "valid");
    assert.equal(results[1].disposition, "import");

    assert.equal(results[2].validationStatus, "duplicate");
    assert.equal(results[2].disposition, "flag");

    assert.equal(results[3].validationStatus, "duplicate");
    assert.equal(results[3].disposition, "skip");
    assert.ok(results[3].issues.some((i) => i.code === "IN_FILE_DUPLICATE_PHONE"));
    assert.ok(results[3].issues.some((i) => i.code === "EXISTING_CRM_DUPLICATE"));

    assert.deepEqual(summary.dispositionSummary, {
      willImport: 1,
      willFlag: 1,
      willSkip: 1,
      willReject: 1,
    });
  });
});
