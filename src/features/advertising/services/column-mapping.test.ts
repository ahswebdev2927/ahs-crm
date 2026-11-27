import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { columnMappingConfigSchema } from "../schemas/column-mapping.schema";
import {
  suggestColumnMapping,
  validateMappingAgainstHeaders,
  applyColumnMappingToRow,
} from "./column-mapping.service";
import { normalizeLeadPayload } from "./lead-normalizer.service";

describe("Phase 1.3 - Column Mapping Service & Schema Unit Tests", () => {
  it("auto-suggests mappings from common spreadsheet header aliases", () => {
    const headers = [
      "Full Name",
      "Contact Number",
      "E-mail",
      "Company",
      "City",
      "Message",
      "Campaign",
      "Extra Column",
    ];

    const suggested = suggestColumnMapping(headers);

    assert.equal(suggested["Full Name"], "name");
    assert.equal(suggested["Contact Number"], "phone");
    assert.equal(suggested["E-mail"], "email");
    assert.equal(suggested["Company"], "company");
    assert.equal(suggested["City"], "city");
    assert.equal(suggested["Message"], "requirements");
    assert.equal(suggested["Campaign"], "campaignName");
    assert.equal(suggested["Extra Column"], undefined);
  });

  it("auto-suggests split First Name and Last Name when Full Name is absent", () => {
    const headers = ["First Name", "Last Name", "Mobile", "Source Details"];
    const suggested = suggestColumnMapping(headers);

    assert.equal(suggested["First Name"], "firstName");
    assert.equal(suggested["Last Name"], "lastName");
    assert.equal(suggested["Mobile"], "phone");
    assert.equal(suggested["Source Details"], "source");
  });

  it("validates required Name/FirstName and Phone and rejects duplicate target mappings", () => {
    const validFull = columnMappingConfigSchema.safeParse({
      mappings: { "Customer Name": "name", Mobile: "phone" },
    });
    assert.equal(validFull.success, true);

    const validSplit = columnMappingConfigSchema.safeParse({
      mappings: { "First Name": "firstName", "Last Name": "lastName", Phone: "phone" },
    });
    assert.equal(validSplit.success, true);

    const missingPhone = columnMappingConfigSchema.safeParse({
      mappings: { "Full Name": "name", Email: "email" },
    });
    assert.equal(missingPhone.success, false);

    const missingName = columnMappingConfigSchema.safeParse({
      mappings: { Mobile: "phone", Email: "email" },
    });
    assert.equal(missingName.success, false);

    const duplicateTarget = columnMappingConfigSchema.safeParse({
      mappings: { "Phone 1": "phone", "Phone 2": "phone", Name: "name" },
    });
    assert.equal(duplicateTarget.success, false);
  });

  it("rejects mappings that reference unknown spreadsheet headers", () => {
    assert.throws(
      () =>
        validateMappingAgainstHeaders(
          { mappings: { "Nonexistent Col": "name", Phone: "phone" } },
          ["Full Name", "Phone"]
        ),
      (err: unknown) => (err as { errorCode?: string })?.errorCode === "INVALID_COLUMN_MAPPING"
    );
  });

  it("applies mapping to raw row: combines split names, formats location notes, applies defaults, ignores unmapped", () => {
    const rawRow = {
      "First Name": "Aarav",
      "Last Name": "Sharma",
      "Mobile": "+91 98765 43210",
      "City": "Pune",
      "State": "Maharashtra",
      "Notes": "Interested in 5kW rooftop",
      "Campaign": "",
      "Internal Garbage": "ignore-me",
    };

    const mapped = applyColumnMappingToRow(rawRow, {
      mappings: {
        "First Name": "firstName",
        "Last Name": "lastName",
        Mobile: "phone",
        City: "city",
        State: "state",
        Notes: "notes",
        Campaign: "campaignName",
      },
      defaults: {
        campaignName: "Solar Expo 2026",
        sourceDetails: "Expo CSV",
      },
    });

    assert.equal(mapped.name, "Aarav Sharma");
    assert.equal(mapped.phone, "+91 98765 43210");
    assert.equal(mapped.campaignName, "Solar Expo 2026");
    assert.equal(mapped.source, "Expo CSV");
    assert.equal(mapped.notes, "Interested in 5kW rooftop\nCity: Pune | State: Maharashtra");
    assert.equal("Internal Garbage" in mapped, false);

    // Ensure normalizeLeadPayload does not duplicate already-appended location notes
    const normalized = normalizeLeadPayload(mapped as unknown as Record<string, unknown>, "csv");
    assert.equal(normalized.name, "Aarav Sharma");
    assert.equal(normalized.phone, "9876543210");
    assert.equal(normalized.notes, "Interested in 5kW rooftop\nCity: Pune | State: Maharashtra");
  });
});
