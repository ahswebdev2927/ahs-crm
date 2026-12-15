import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  googleWebhookEnvSchema,
  googleWebhookPayloadSchema,
} from "./google-webhook.schema";

describe("googleWebhookEnvSchema", () => {
  it("parses comma-separated secrets, trims whitespace, and deduplicates", () => {
    const result = googleWebhookEnvSchema.parse({
      GOOGLE_WEBHOOK_SECRETS: " secret-one , secret-two,secret-one , ",
    });

    assert.deepEqual(result, ["secret-one", "secret-two"]);
  });

  it("falls back to GOOGLE_WEBHOOK_SECRET when GOOGLE_WEBHOOK_SECRETS is unset", () => {
    const result = googleWebhookEnvSchema.parse({
      GOOGLE_WEBHOOK_SECRET: "single-secret",
    });

    assert.deepEqual(result, ["single-secret"]);
  });

  it("rejects when no non-empty secrets are configured", () => {
    const parsed = googleWebhookEnvSchema.safeParse({
      GOOGLE_WEBHOOK_SECRETS: " ,  ",
    });

    assert.equal(parsed.success, false);
  });
});

describe("googleWebhookPayloadSchema", () => {
  it("accepts a valid Google Lead Form webhook payload with numeric and string IDs", () => {
    const parsed = googleWebhookPayloadSchema.parse({
      lead_id: "Cj0KCQjw12345",
      google_key: "secret-one",
      form_id: 987654321,
      campaign_id: "1234567890",
      adgroup_id: 555666777,
      creative_id: "888999000",
      gcl_id: "gclid-abc",
      api_version: "1.0",
      is_test: false,
      user_column_data: [
        {
          column_id: "FULL_NAME",
          column_name: "Full Name",
          string_value: "Aarav Sharma",
        },
        {
          column_id: "PHONE_NUMBER",
          column_name: "Phone Number",
          string_value: "+919876543210",
        },
      ],
      extra_google_field: "preserved",
    });

    assert.equal(parsed.lead_id, "Cj0KCQjw12345");
    assert.equal(parsed.form_id, "987654321");
    assert.equal(parsed.campaign_id, "1234567890");
    assert.equal(parsed.adgroup_id, "555666777");
    assert.equal(parsed.creative_id, "888999000");
    assert.equal(parsed.is_test, false);
    assert.equal(parsed.user_column_data.length, 2);
    assert.equal((parsed as Record<string, unknown>).extra_google_field, "preserved");
  });

  it("defaults is_test to false and user_column_data to empty array when omitted", () => {
    const parsed = googleWebhookPayloadSchema.parse({
      lead_id: "lead-1",
      google_key: "key-1",
      form_id: "111222333",
    });

    assert.equal(parsed.is_test, false);
    assert.deepEqual(parsed.user_column_data, []);
  });

  it("rejects missing lead_id, google_key, or invalid form_id", () => {
    assert.equal(
      googleWebhookPayloadSchema.safeParse({
        google_key: "key-1",
        form_id: "111",
      }).success,
      false
    );

    assert.equal(
      googleWebhookPayloadSchema.safeParse({
        lead_id: "lead-1",
        form_id: "111",
      }).success,
      false
    );

    assert.equal(
      googleWebhookPayloadSchema.safeParse({
        lead_id: "lead-1",
        google_key: "key-1",
        form_id: -5,
      }).success,
      false
    );
  });
});
