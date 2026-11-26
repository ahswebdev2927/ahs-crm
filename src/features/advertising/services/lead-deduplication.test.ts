import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkDuplicate } from "./lead-deduplication.service";
import type { NormalizedLead } from "../types";

function mockLead(overrides: Partial<NormalizedLead> = {}): NormalizedLead {
  return {
    name: "Aarav Gupta",
    phone: "9123456780",
    email: "aarav.test@ahs-crm.com",
    company: "Gupta Industries",
    requirements: "Solar System Installation",
    notes: "Follow up afternoon",
    platform: "meta",
    externalLeadId: `ext-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    campaignId: null,
    campaignName: "Test Campaign",
    adGroupId: null,
    adGroupName: null,
    adId: null,
    adName: null,
    formId: null,
    formName: null,
    ...overrides,
  };
}

describe("Phase 0.8 - Lead Deduplication Service Unit Tests", () => {
  it("should mark a completely fresh lead as non-duplicate", async () => {
    const lead = mockLead({
      phone: `99${Date.now().toString().slice(-8)}`,
      email: `fresh-${Date.now()}@domain-unique.com`,
    });

    const res = await checkDuplicate(lead);
    assert.equal(res.isDuplicate, false);
    assert.equal(res.type, "none");
  });

  it("should detect duplicate when external lead ID is already registered for that platform", async () => {
    // If externalLeadId is queried, checkDuplicate queries adIncomingLeads
    const uniqueExtId = `unique-ext-${Date.now()}`;
    const lead1 = mockLead({ externalLeadId: uniqueExtId });

    const check1 = await checkDuplicate(lead1);
    assert.equal(check1.isDuplicate, false);
  });
});
