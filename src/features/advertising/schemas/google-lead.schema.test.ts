import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  googleIncomingLeadsQuerySchema,
  googleLeadFormSubmissionRowSchema,
  googleLeadIdSchema,
  googleLeadProcessingJobMetadataSchema,
  googleLeadProcessRequestSchema,
  googleLeadRetrievalJobMetadataSchema,
  googleLeadRetrieveRequestSchema,
} from "./google-lead.schema";

describe("google-lead.schema", () => {
  describe("googleLeadIdSchema", () => {
    it("accepts valid alphanumeric and punctuation lead IDs", () => {
      assert.equal(
        googleLeadIdSchema.parse("TeSter-123_abc:456/789=1"),
        "TeSter-123_abc:456/789=1"
      );
    });

    it("rejects lead IDs with quotes, spaces, or GAQL injection characters", () => {
      assert.equal(googleLeadIdSchema.safeParse("abc' OR '1'='1").success, false);
      assert.equal(googleLeadIdSchema.safeParse('abc"123').success, false);
      assert.equal(googleLeadIdSchema.safeParse("abc 123").success, false);
      assert.equal(googleLeadIdSchema.safeParse("abc\\123").success, false);
    });
  });

  describe("googleLeadFormSubmissionRowSchema", () => {
    it("normalizes camelCase GAQL lead_form_submission_data rows", () => {
      const parsed = googleLeadFormSubmissionRowSchema.parse({
        leadFormSubmissionData: {
          resourceName: "customers/1234567890/leadFormSubmissionData/lead-1001",
          id: "lead-1001",
          asset: "customers/1234567890/assets/998877",
          campaign: "customers/1234567890/campaigns/112233",
          adGroup: "customers/1234567890/adGroups/445566",
          adGroupAd: "customers/1234567890/adGroupAds/445566~778899",
          gclid: "EAIaIQobChMI123",
          submissionDateTime: "2026-12-16 10:15:30",
          leadFormSubmissionFields: [
            { fieldType: "full_name", fieldValue: "  Rohan Sharma " },
            { fieldType: "EMAIL", fieldValue: "rohan@example.com" },
            { fieldType: "PHONE_NUMBER", fieldValue: "" },
          ],
          customLeadFormSubmissionFields: [
            { questionText: "Project Type", fieldValue: "Commercial" },
          ],
        },
      });

      assert.deepEqual(parsed, {
        id: "lead-1001",
        resourceName: "customers/1234567890/leadFormSubmissionData/lead-1001",
        formId: "998877",
        campaignId: "112233",
        adGroupId: "445566",
        adId: "778899",
        gclid: "EAIaIQobChMI123",
        submissionDateTime: "2026-12-16 10:15:30",
        fields: [
          { fieldType: "FULL_NAME", fieldValue: "Rohan Sharma" },
          { fieldType: "EMAIL", fieldValue: "rohan@example.com" },
        ],
        customFields: [
          { questionText: "Project Type", fieldValue: "Commercial" },
        ],
      });
    });

    it("normalizes snake_case rows and handles missing optional metadata", () => {
      const parsed = googleLeadFormSubmissionRowSchema.parse({
        lead_form_submission_data: {
          id: "lead-2002",
          asset: "customers/1234567890/assets/555",
          lead_form_submission_fields: [
            { field_type: "PHONE_NUMBER", field_value: "+91 9876543210" },
          ],
        },
      });

      assert.equal(parsed.id, "lead-2002");
      assert.equal(parsed.formId, "555");
      assert.equal(parsed.campaignId, null);
      assert.equal(parsed.adGroupId, null);
      assert.equal(parsed.adId, null);
      assert.equal(parsed.gclid, null);
      assert.deepEqual(parsed.fields, [
        { fieldType: "PHONE_NUMBER", fieldValue: "+91 9876543210" },
      ]);
      assert.deepEqual(parsed.customFields, []);
    });
  });

  describe("googleLeadRetrievalJobMetadataSchema & googleLeadProcessingJobMetadataSchema", () => {
    it("parses retrieval job metadata written by webhook ingestion", () => {
      const parsed = googleLeadRetrievalJobMetadataSchema.parse({
        connectionId: "conn-1",
        accountId: null,
        internalFormId: null,
        internalCampaignId: null,
        externalLeadId: "lead-900",
        formId: 12345,
        campaignId: null,
        adGroupId: null,
        creativeId: null,
        gclId: "gclid-abc",
        apiVersion: "1.0",
        userColumnDataCount: 2,
        receivedAt: "2026-12-16T05:00:00.000Z",
      });

      assert.equal(parsed.formId, "12345");
      assert.equal(parsed.accountId, null);
      assert.equal(parsed.externalLeadId, "lead-900");
    });

    it("parses processing job metadata", () => {
      const parsed = googleLeadProcessingJobMetadataSchema.parse({
        incomingLeadId: "inc-1",
        externalLeadId: "lead-900",
      });

      assert.equal(parsed.incomingLeadId, "inc-1");
    });
  });

  describe("googleLeadRetrieveRequestSchema & googleIncomingLeadsQuerySchema", () => {
    it("defaults mode to process_pending and limit to 20", () => {
      const parsed = googleLeadRetrieveRequestSchema.parse({});
      assert.deepEqual(parsed, { mode: "process_pending", limit: 20 });
    });

    it("requires leadId and accountId when mode is fetch_single", () => {
      const missingBoth = googleLeadRetrieveRequestSchema.safeParse({
        mode: "fetch_single",
      });
      assert.equal(missingBoth.success, false);

      const valid = googleLeadRetrieveRequestSchema.parse({
        mode: "fetch_single",
        leadId: "lead-123",
        accountId: "acc-1",
      });
      assert.equal(valid.mode, "fetch_single");
    });

    it("validates incoming leads query defaults and bounds", () => {
      const parsed = googleIncomingLeadsQuerySchema.parse({});
      assert.deepEqual(parsed, { page: 1, limit: 20 });

      assert.equal(
        googleIncomingLeadsQuerySchema.safeParse({ status: "invalid" }).success,
        false
      );
    });
  });

  describe("googleLeadProcessRequestSchema", () => {
    it("defaults mode to process_pending, allowRetryStatuses to true, and limit to 20", () => {
      const parsed = googleLeadProcessRequestSchema.parse({});
      assert.deepEqual(parsed, {
        mode: "process_pending",
        allowRetryStatuses: true,
        limit: 20,
      });
    });

    it("requires incomingLeadId when mode is process_single", () => {
      const missingId = googleLeadProcessRequestSchema.safeParse({
        mode: "process_single",
      });
      assert.equal(missingId.success, false);

      const valid = googleLeadProcessRequestSchema.parse({
        mode: "process_single",
        incomingLeadId: "inc-123",
        allowRetryStatuses: false,
      });
      assert.equal(valid.mode, "process_single");
      assert.equal(valid.incomingLeadId, "inc-123");
      assert.equal(valid.allowRetryStatuses, false);
    });

    it("rejects out-of-bounds limit values", () => {
      assert.equal(
        googleLeadProcessRequestSchema.safeParse({ limit: 0 }).success,
        false
      );
      assert.equal(
        googleLeadProcessRequestSchema.safeParse({ limit: 51 }).success,
        false
      );
    });
  });
});
