import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizePhoneNumber,
  normalizeEmail,
  normalizeLeadPayload,
  normalizeGoogleLeadPayload,
} from "./lead-normalizer.service";

describe("Phase 0.8 - Lead Normalizer Service Unit Tests", () => {
  describe("Phone Number Normalization", () => {
    it("should normalize raw 10-digit Indian mobile number", () => {
      assert.equal(normalizePhoneNumber("9876543210"), "9876543210");
    });

    it("should strip formatting characters (spaces, dashes, parens, dots)", () => {
      assert.equal(normalizePhoneNumber("+91 (98765) 432-10"), "9876543210");
      assert.equal(normalizePhoneNumber("98765.43210"), "9876543210");
    });

    it("should strip leading '0' prefix", () => {
      assert.equal(normalizePhoneNumber("09876543210"), "9876543210");
    });

    it("should strip country code '91' and '+91'", () => {
      assert.equal(normalizePhoneNumber("919876543210"), "9876543210");
      assert.equal(normalizePhoneNumber("+919876543210"), "9876543210");
    });

    it("should preserve valid international numbers with plus", () => {
      assert.equal(normalizePhoneNumber("+14155552671"), "+14155552671");
    });

    it("should return null for empty or invalid input", () => {
      assert.equal(normalizePhoneNumber(""), null);
      assert.equal(normalizePhoneNumber("   "), null);
      assert.equal(normalizePhoneNumber(null), null);
      assert.equal(normalizePhoneNumber(undefined), null);
    });
  });

  describe("Email Normalization", () => {
    it("should trim and lowercase standard email", () => {
      assert.equal(normalizeEmail("  Prospect@AHS.in  "), "prospect@ahs.in");
    });

    it("should reject invalid email formats", () => {
      assert.equal(normalizeEmail("notanemail"), null);
      assert.equal(normalizeEmail("prospect@"), null);
      assert.equal(normalizeEmail("@domain.com"), null);
      assert.equal(normalizeEmail(""), null);
      assert.equal(normalizeEmail(null), null);
    });
  });

  describe("Normalized Lead Payload Mapping", () => {
    it("should map Meta-style payload with first and last name", () => {
      const raw = {
        first_name: "Rahul",
        last_name: "Sharma",
        phone_number: "+91 98765 12345",
        email: "Rahul.Sharma@Example.com",
        campaign_name: "AHS Bangalore Solar Campaign",
        id: "meta_lead_1001",
      };

      const normalized = normalizeLeadPayload(raw, "meta");
      assert.equal(normalized.name, "Rahul Sharma");
      assert.equal(normalized.phone, "9876512345");
      assert.equal(normalized.email, "rahul.sharma@example.com");
      assert.equal(normalized.campaignName, "AHS Bangalore Solar Campaign");
      assert.equal(normalized.externalLeadId, "meta_lead_1001");
      assert.equal(normalized.platform, "meta");
    });

    it("should map Google-style payload with contact_number", () => {
      const raw = {
        fullName: "Priya Patel",
        contactNumber: "09988776655",
        emailAddress: "priya@business.org",
        company: "Patel Enterprises",
        service_needed: "Industrial HVAC Installation",
        campaign: "Google Search Ads 2026",
      };

      const normalized = normalizeLeadPayload(raw, "google");
      assert.equal(normalized.name, "Priya Patel");
      assert.equal(normalized.phone, "9988776655");
      assert.equal(normalized.email, "priya@business.org");
      assert.equal(normalized.company, "Patel Enterprises");
      assert.equal(normalized.requirements, "Industrial HVAC Installation");
      assert.equal(normalized.campaignName, "Google Search Ads 2026");
      assert.equal(normalized.platform, "google");
    });
  });

  describe("Google Lead Submission Normalization", () => {
    it("normalizes Google Ads API submission with local hierarchy hints and custom questions", () => {
      const normalized = normalizeGoogleLeadPayload(
        {
          kind: "api",
          submission: {
            id: "g-lead-1",
            resourceName: "customers/1112223334/leadFormSubmissionData/g-lead-1",
            formId: "5001",
            campaignId: "1001",
            adGroupId: null,
            adId: null,
            gclid: "gclid-123",
            submissionDateTime: "2026-12-16 10:15:30",
            fields: [
              { fieldType: "FULL_NAME", fieldValue: "Vikram Desai" },
              { fieldType: "PHONE_NUMBER", fieldValue: "+91 98200 11223" },
              { fieldType: "EMAIL", fieldValue: "Vikram@Desai.in" },
              { fieldType: "CITY", fieldValue: "Pune" },
            ],
            customFields: [
              { questionText: "Service Needed", fieldValue: "Chiller AMC" },
            ],
          },
        },
        {
          campaignName: "Pune Industrial HVAC",
          formName: "Industrial Quote Form",
        }
      );

      assert.equal(normalized.platform, "google");
      assert.equal(normalized.externalLeadId, "g-lead-1");
      assert.equal(normalized.name, "Vikram Desai");
      assert.equal(normalized.phone, "9820011223");
      assert.equal(normalized.email, "vikram@desai.in");
      assert.equal(normalized.campaignId, "1001");
      assert.equal(normalized.campaignName, "Pune Industrial HVAC");
      assert.equal(normalized.adGroupId, null);
      assert.equal(normalized.adId, null);
      assert.equal(normalized.formId, "5001");
      assert.equal(normalized.formName, "Industrial Quote Form");
      assert.equal(normalized.submittedAt, "2026-12-16T10:15:30.000Z");
      assert.ok(normalized.notes?.includes("Pune"));
      assert.deepEqual(normalized.customFields?.customQuestions, [
        { question: "Service Needed", answer: "Chiller AMC" },
      ]);
    });

    it("normalizes webhook user_column_data fallback and preserves null for missing metadata", () => {
      const normalized = normalizeGoogleLeadPayload(
        {
          kind: "webhook",
          payload: {
            lead_id: "g-wh-2",
            google_key: "[REDACTED]",
            form_id: "7001",
            is_test: false,
            user_column_data: [
              { column_id: "EMAIL", string_value: "onlyemail@example.com" },
              {
                column_id: "CUSTOM_Q1",
                column_name: "Preferred Time",
                string_value: "Morning",
              },
            ],
          },
        },
        { receivedAt: "2026-12-16T05:30:00.000Z" }
      );

      assert.equal(normalized.platform, "google");
      assert.equal(normalized.externalLeadId, "g-wh-2");
      assert.equal(normalized.name, "Unnamed Lead");
      assert.equal(normalized.phone, null);
      assert.equal(normalized.email, "onlyemail@example.com");
      assert.equal(normalized.campaignId, null);
      assert.equal(normalized.adGroupId, null);
      assert.equal(normalized.adId, null);
      assert.equal(normalized.formId, "7001");
      assert.equal(normalized.submittedAt, "2026-12-16T05:30:00.000Z");
      assert.deepEqual(normalized.customFields?.customQuestions, [
        { question: "Preferred Time", answer: "Morning" },
      ]);
    });
  });
});
