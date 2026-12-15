import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { and, eq, inArray, like } from "drizzle-orm";
import { db } from "@/db";
import { adSyncJobs, adWebhookEvents } from "@/db/schema";
import { rateLimits } from "@/db/schema/security";
import { proxy } from "@/proxy";
import {
  GOOGLE_LEAD_RETRIEVAL_JOB_TYPE,
  GOOGLE_WEBHOOK_MAX_BODY_BYTES,
} from "@/features/advertising/constants/google.constants";
import { POST as googleWebhookPost } from "./route";

const ORIGINAL_ENV = { ...process.env };
const TEST_LEAD_ID = "google_route_test_lead_1";
const TEST_JOB_KEY = `google:lead_retrieval:${TEST_LEAD_ID}`;

async function cleanupFixtures() {
  await db.delete(rateLimits).where(like(rateLimits.key, "google_webhook_%"));
  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "google"),
        eq(adSyncJobs.jobType, GOOGLE_LEAD_RETRIEVAL_JOB_TYPE),
        eq(adSyncJobs.idempotencyKey, TEST_JOB_KEY)
      )
    );
  await db
    .delete(adWebhookEvents)
    .where(
      and(
        eq(adWebhookEvents.platform, "google"),
        inArray(adWebhookEvents.externalLeadId, [TEST_LEAD_ID])
      )
    );
}

describe("Google Lead Form Webhook Route & Proxy Security", () => {
  before(async () => {
    process.env.APP_ENV = "development";
    process.env.GOOGLE_WEBHOOK_SECRETS = "route_test_google_secret_123";
    await cleanupFixtures();
  });

  after(async () => {
    await cleanupFixtures();
    process.env = { ...ORIGINAL_ENV };
  });

  it("exempts /api/webhooks/google from browser CORS/CSRF checks while enforcing on other webhook paths", async () => {
    const mutableEnv = process.env as Record<string, string | undefined>;
    const prevNodeEnv = mutableEnv.NODE_ENV;
    const prevAppEnv = mutableEnv.APP_ENV;
    const prevAllowed = mutableEnv.ALLOWED_ORIGINS;

    try {
      mutableEnv.NODE_ENV = "production";
      mutableEnv.APP_ENV = "production";
      mutableEnv.ALLOWED_ORIGINS = "https://crm.example.com";

      const googleReq = new NextRequest("https://crm.example.com/api/webhooks/google", {
        method: "POST",
        headers: {
          host: "crm.example.com",
          origin: "https://evil.example.com",
        },
      });
      const googleRes = await proxy(googleReq);
      assert.equal(googleRes.status, 200);

      const otherReq = new NextRequest("https://crm.example.com/api/webhooks/other", {
        method: "POST",
        headers: {
          host: "crm.example.com",
          origin: "https://evil.example.com",
        },
      });
      const otherRes = await proxy(otherReq);
      assert.equal(otherRes.status, 403);
    } finally {
      mutableEnv.NODE_ENV = prevNodeEnv;
      mutableEnv.APP_ENV = prevAppEnv;
      if (prevAllowed === undefined) {
        delete mutableEnv.ALLOWED_ORIGINS;
      } else {
        mutableEnv.ALLOWED_ORIGINS = prevAllowed;
      }
    }
  });

  it("processes valid POST requests with 200 and deduplicates retries", async () => {
    const body = JSON.stringify({
      lead_id: TEST_LEAD_ID,
      google_key: "route_test_google_secret_123",
      form_id: "777888999",
      campaign_id: "111222333",
      user_column_data: [{ column_id: "FULL_NAME", string_value: "Test Lead" }],
    });

    const routeCtx = { params: Promise.resolve({}) };
    const req1 = new NextRequest("http://localhost:3000/api/webhooks/google", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "10.0.0.1",
      },
      body,
    });
    const res1 = await googleWebhookPost(req1, routeCtx);
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as {
      status: boolean;
      data: { outcome: string; leadId: string };
    };
    assert.equal(json1.status, true);
    assert.equal(json1.data.outcome, "queued");
    assert.equal(json1.data.leadId, TEST_LEAD_ID);

    const req2 = new NextRequest("http://localhost:3000/api/webhooks/google", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "10.0.0.1",
      },
      body,
    });
    const res2 = await googleWebhookPost(req2, routeCtx);
    assert.equal(res2.status, 200);
    const json2 = (await res2.json()) as {
      status: boolean;
      data: { outcome: string };
    };
    assert.equal(json2.status, true);
    assert.equal(json2.data.outcome, "duplicate");
  });

  it("rejects invalid google_key with 401 and malformed payloads with 400", async () => {
    const routeCtx = { params: Promise.resolve({}) };
    const badKeyReq = new NextRequest("http://localhost:3000/api/webhooks/google", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        lead_id: "rejected_lead_1",
        google_key: "invalid_secret",
        form_id: "777888999",
      }),
    });
    const badKeyRes = await googleWebhookPost(badKeyReq, routeCtx);
    assert.equal(badKeyRes.status, 401);

    const badJsonReq = new NextRequest("http://localhost:3000/api/webhooks/google", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    const badJsonRes = await googleWebhookPost(badJsonReq, routeCtx);
    assert.equal(badJsonRes.status, 400);
  });

  it("rejects oversized payloads exceeding GOOGLE_WEBHOOK_MAX_BODY_BYTES with 413", async () => {
    const oversizedReq = new NextRequest("http://localhost:3000/api/webhooks/google", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(GOOGLE_WEBHOOK_MAX_BODY_BYTES + 1),
      },
      body: "{}",
    });
    const res = await googleWebhookPost(oversizedReq, { params: Promise.resolve({}) });
    assert.equal(res.status, 413);
  });
});
