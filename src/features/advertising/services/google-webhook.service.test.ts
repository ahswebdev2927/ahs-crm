import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { adSyncJobs, adWebhookEvents } from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { GOOGLE_LEAD_RETRIEVAL_JOB_TYPE } from "../constants/google.constants";
import {
  getGoogleWebhookStatus,
  processGoogleWebhookDelivery,
  verifyGoogleWebhookKey,
} from "./google-webhook.service";

const ORIGINAL_ENV = { ...process.env };
const TEST_LEAD_ID = "test-svc-lead-1";
const TEST_ROTATED_LEAD_ID = "test-svc-lead-rotated-2";
const TEST_TEST_LEAD_ID = "test-svc-is-test-3";

async function cleanupFixtures() {
  const testLeadIds = [TEST_LEAD_ID, TEST_ROTATED_LEAD_ID, TEST_TEST_LEAD_ID];
  const testJobKeys = [
    `google:lead_retrieval:${TEST_LEAD_ID}`,
    `google:lead_retrieval:${TEST_ROTATED_LEAD_ID}`,
  ];

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE),
        inArray(adSyncJobs.idempotencyKey, testJobKeys)
      )
    );

  await db
    .delete(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        inArray(adWebhookEvents.externalLeadId, testLeadIds)
      )
    );
}

describe("Google Lead Form Webhook Service", () => {
  before(async () => {
    await cleanupFixtures();
    process.env.GOOGLE_WEBHOOK_SECRETS = "primary_google_key_123, rotated_google_key_456";
  });

  after(async () => {
    await cleanupFixtures();
    process.env = { ...ORIGINAL_ENV };
  });

  it("verifies google_key against comma-separated secrets and rejects invalid keys with 401", () => {
    assert.doesNotThrow(() =>
      verifyGoogleWebhookKey("rotated_google_key_456", [
        "primary_google_key_123",
        "rotated_google_key_456",
      ])
    );

    assert.throws(
      () =>
        verifyGoogleWebhookKey("wrong_key", [
          "primary_google_key_123",
          "rotated_google_key_456",
        ]),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 401 &&
        err.errorCode === "GOOGLE_WEBHOOK_INVALID_KEY"
    );
  });

  it("fails closed with 500 when GOOGLE_WEBHOOK_SECRETS is missing", async () => {
    const prevSecrets = process.env.GOOGLE_WEBHOOK_SECRETS;
    const prevSecret = process.env.GOOGLE_WEBHOOK_SECRET;
    delete process.env.GOOGLE_WEBHOOK_SECRETS;
    delete process.env.GOOGLE_WEBHOOK_SECRET;

    try {
      await assert.rejects(
        () =>
          processGoogleWebhookDelivery(
            Buffer.from(
              JSON.stringify({
                lead_id: TEST_LEAD_ID,
                google_key: "primary_google_key_123",
                form_id: "111",
              })
            )
          ),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.errorCode === "GOOGLE_WEBHOOK_CONFIG_ERROR"
      );
    } finally {
      process.env.GOOGLE_WEBHOOK_SECRETS = prevSecrets;
      if (prevSecret !== undefined) {
        process.env.GOOGLE_WEBHOOK_SECRET = prevSecret;
      }
    }
  });

  it("rejects malformed JSON and invalid payload schemas with 400", async () => {
    await assert.rejects(
      () => processGoogleWebhookDelivery(Buffer.from("{not-json")),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.errorCode === "GOOGLE_WEBHOOK_INVALID_PAYLOAD"
    );

    await assert.rejects(
      () =>
        processGoogleWebhookDelivery(
          Buffer.from(JSON.stringify({ lead_id: "only-lead-id" }))
        ),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.errorCode === "GOOGLE_WEBHOOK_INVALID_PAYLOAD"
    );
  });

  it("persists is_test=true payloads as ignored without enqueuing a retrieval job", async () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        lead_id: TEST_TEST_LEAD_ID,
        google_key: "primary_google_key_123",
        form_id: "987654321",
        campaign_id: "123456789",
        is_test: true,
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Test User" },
        ],
      })
    );

    const res = await processGoogleWebhookDelivery(rawBody);
    assert.equal(res.accepted, true);
    assert.equal(res.outcome, "ignored");
    assert.equal(res.isTest, true);

    const [eventRow] = await db
      .select()
      .from(adWebhookEvents)
      .where(
        and(
          eq(adWebhookEvents.platform, "google"),
          eq(adWebhookEvents.externalLeadId, TEST_TEST_LEAD_ID)
        )
      )
      .limit(1);

    assert.ok(eventRow);
    assert.equal(eventRow.status, "ignored");
    assert.ok(!eventRow.payload.includes("primary_google_key_123"));
    assert.ok(eventRow.payload.includes("[REDACTED]"));

    const jobs = await db
      .select()
      .from(adSyncJobs)
      .where(eq(adSyncJobs.webhookEventId, eventRow.id));
    assert.equal(jobs.length, 0);
  });

  it("queues valid non-test payloads, redacts google_key, supports rotated keys, and deduplicates retries", async () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        lead_id: TEST_LEAD_ID,
        google_key: "primary_google_key_123",
        form_id: 987654321,
        campaign_id: 123456789,
        adgroup_id: 555666,
        creative_id: 777888,
        gcl_id: "gclid-test-1",
        api_version: "1.0",
        is_test: false,
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Priya Nair" },
          { column_id: "PHONE_NUMBER", string_value: "+919876543210" },
        ],
      })
    );

    const first = await processGoogleWebhookDelivery(rawBody);
    assert.equal(first.outcome, "queued");
    assert.equal(first.isTest, false);
    assert.equal(first.leadId, TEST_LEAD_ID);

    const retry = await processGoogleWebhookDelivery(rawBody);
    assert.equal(retry.outcome, "duplicate");

    const rotatedBody = Buffer.from(
      JSON.stringify({
        lead_id: TEST_ROTATED_LEAD_ID,
        google_key: "rotated_google_key_456",
        form_id: "987654321",
      })
    );
    const rotatedRes = await processGoogleWebhookDelivery(rotatedBody);
    assert.equal(rotatedRes.outcome, "queued");

    const [storedEvent] = await db
      .select()
      .from(adWebhookEvents)
      .where(
        and(
          eq(adWebhookEvents.platform, "google"),
          eq(adWebhookEvents.externalLeadId, TEST_LEAD_ID)
        )
      )
      .limit(1);

    assert.ok(storedEvent);
    assert.equal(storedEvent.status, "queued");
    assert.ok(!storedEvent.payload.includes("primary_google_key_123"));
    assert.ok(storedEvent.payload.includes("[REDACTED]"));

    const status = await getGoogleWebhookStatus();
    assert.equal(status.configured, true);
    assert.equal(status.endpointPath, "/api/webhooks/google");
    assert.ok(status.summary.eventCounts.queued >= 2);
  });
});
