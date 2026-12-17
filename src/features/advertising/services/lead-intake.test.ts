import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ingestLead } from "./lead-intake.service";
import { db } from "@/db";
import { leads, adIncomingLeads } from "@/db/schema";
import { eq } from "drizzle-orm";

describe("Phase 0.8 - Shared Lead Intake Integration Tests", () => {
  const testPhone = `98${Math.floor(10000000 + Math.random() * 90000000)}`;
  const testEmail = `lead.intake.${Date.now()}@example.in`;
  let createdCrmLeadId: string | null = null;

  it("should successfully ingest a new unique incoming lead into the CRM", async () => {
    const rawPayload = {
      full_name: "Vikram Malhotra",
      phone_number: `+91 ${testPhone}`,
      email_address: testEmail,
      company: "Malhotra Technologies",
      service_needed: "Rooftop Commercial Solar",
      campaign_name: "Meta Solar Lead Ads 2026",
      id: `meta_intake_test_${Date.now()}`,
    };

    const result = await ingestLead(rawPayload, {
      platform: "meta",
      sourceLabel: "Meta Ads: Solar Campaign",
      rawPayload,
    });

    assert.equal(result.status, "processed");
    assert.equal(result.isDuplicate, false);
    assert.ok(result.crmLeadId, "Must return created CRM lead ID");
    createdCrmLeadId = result.crmLeadId;

    // Verify lead exists in CRM database
    const crmLead = await db
      .select()
      .from(leads)
      .where(eq(leads.id, result.crmLeadId))
      .get();

    assert.ok(crmLead, "Lead must exist in CRM leads table");
    assert.equal(crmLead.name, "Vikram Malhotra");
    assert.equal(crmLead.phone, testPhone);
    assert.equal(crmLead.email, testEmail);
    assert.equal(crmLead.stageId, 1, "Must be initialized in Stage 1 ('New Lead')");
    assert.ok(crmLead.source?.includes("Meta Ads"), "Source label must be recorded");

    // Verify incoming lead record exists in ad_incoming_leads
    const incomingRecord = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.id, result.incomingLeadId))
      .get();

    assert.ok(incomingRecord);
    assert.equal(incomingRecord.status, "processed");
    assert.equal(incomingRecord.crmLeadId, result.crmLeadId);
  });

  it("should detect duplicate on repeat submission with same phone number", async () => {
    const rawDuplicatePayload = {
      full_name: "Vikram Malhotra (Repeat Inquiry)",
      phone_number: testPhone, // Matching phone
      email_address: `another.${Date.now()}@example.in`,
      service_needed: "Battery Storage Addition",
      campaign_name: "Meta Solar Retargeting",
      id: `meta_intake_test_repeat_${Date.now()}`,
    };

    const duplicateResult = await ingestLead(rawDuplicatePayload, {
      platform: "meta",
      sourceLabel: "Meta Ads: Retargeting",
      rawPayload: rawDuplicatePayload,
    });

    assert.equal(duplicateResult.status, "duplicate_detected");
    assert.equal(duplicateResult.isDuplicate, true);
    assert.equal(duplicateResult.crmLeadId, null, "Must NOT create a duplicate lead in CRM");
    assert.equal(duplicateResult.duplicateOfLeadId, createdCrmLeadId);

    // Verify incoming record is flagged as duplicate_detected
    const incomingRecord = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.id, duplicateResult.incomingLeadId))
      .get();

    assert.ok(incomingRecord);
    assert.equal(incomingRecord.status, "duplicate_detected");
    assert.equal(incomingRecord.duplicateOfLeadId, createdCrmLeadId);
  });

  it("should format Google customQuestions and gclId into CRM lead notes", async () => {
    const uniqueSuffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const googlePhone = `97${Math.floor(10000000 + Math.random() * 90000000)}`;
    const googleEmail = `google.intake.${uniqueSuffix}@example.in`;

    const rawGooglePayload = {
      full_name: "Ananya Deshmukh",
      phone_number: `+91 ${googlePhone}`,
      email_address: googleEmail,
      campaign_name: "Google Search Solar 2026",
      id: `google_intake_test_${uniqueSuffix}`,
      gclId: "EAIaIQobChMI_google_test_123",
      customQuestions: [
        { question: "Property Type", answer: "Industrial Warehouse" },
        { question: "Monthly Electricity Bill", answer: "₹1,50,000+" },
        { question: "Empty Answer", answer: "   " },
      ],
    };

    const result = await ingestLead(rawGooglePayload, {
      platform: "google",
      rawPayload: rawGooglePayload,
    });

    assert.equal(result.status, "processed");
    assert.ok(result.crmLeadId, "Must return created CRM lead ID");

    const crmLead = await db
      .select()
      .from(leads)
      .where(eq(leads.id, result.crmLeadId))
      .get();

    assert.ok(crmLead, "Google CRM lead must exist");
    assert.ok(crmLead.notes?.includes("Form Responses:"), "Notes must include Form Responses");
    assert.ok(
      crmLead.notes?.includes("- Property Type: Industrial Warehouse"),
      "Notes must include custom question answer"
    );
    assert.ok(
      crmLead.notes?.includes("- Monthly Electricity Bill: ₹1,50,000+"),
      "Notes must include second custom question answer"
    );
    assert.ok(
      !crmLead.notes?.includes("Empty Answer"),
      "Notes must omit empty custom question answers"
    );
    assert.ok(
      crmLead.notes?.includes("Google Click ID (GCLID): EAIaIQobChMI_google_test_123"),
      "Notes must include GCLID"
    );
  });
});
