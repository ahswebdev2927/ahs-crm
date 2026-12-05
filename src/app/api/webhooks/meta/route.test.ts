import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { and, inArray, like } from "drizzle-orm";
import { db } from "@/db";
import { adWebhookEvents } from "@/db/schema";
import { rateLimits } from "@/db/schema/security";
import { proxy } from "@/proxy";
import { AppError } from "@/lib/errors/AppError";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GET as webhookGet, POST as webhookPost } from "./route";
import { POST as subscriptionPost } from "@/app/api/integrations/meta/webhooks/subscriptions/route";

const ORIGINAL_ENV = { ...process.env };

function setTestEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = "route_test_meta_app_secret_123456";
  process.env.META_WEBHOOK_VERIFY_TOKEN = "route_test_verify_token_123456";
  process.env.META_GRAPH_API_VERSION = "v27.0";
}

describe("Phase 2.5 — Meta Webhook Route & Proxy Security", () => {
  before(async () => {
    setTestEnv();
    await db.delete(rateLimits).where(like(rateLimits.key, "meta_webhook_%"));
    await db
      .delete(adWebhookEvents)
      .where(
        and(
          inArray(adWebhookEvents.platform, ["meta"]),
          inArray(adWebhookEvents.eventId, [
            "meta:leadgen:route_test_444",
            "meta:leadgen:route_pretty_1",
            "meta:leadgen:route_rejected_1",
          ])
        )
      );
  });

  after(async () => {
    process.env = { ...ORIGINAL_ENV };
    await db.delete(rateLimits).where(like(rateLimits.key, "meta_webhook_%"));
    await db
      .delete(adWebhookEvents)
      .where(
        and(
          inArray(adWebhookEvents.platform, ["meta"]),
          inArray(adWebhookEvents.eventId, [
            "meta:leadgen:route_test_444",
            "meta:leadgen:route_pretty_1",
            "meta:leadgen:route_rejected_1",
          ])
        )
      );
  });

  it("1. Proxy exempts /api/webhooks/meta without browser Origin/session while still enforcing Origin/CSRF on other webhook paths", async () => {
    const mutableEnv = process.env as Record<string, string | undefined>;
    mutableEnv.NODE_ENV = "production";
    mutableEnv.APP_ENV = "production";
    mutableEnv.ALLOWED_ORIGINS = "https://crm.example.com";

    const metaWebhookReq = new NextRequest("https://crm.example.com/api/webhooks/meta", {
      method: "POST",
      headers: {
        host: "crm.example.com",
        origin: "https://evil.example.com",
      },
    });
    const metaWebhookRes = await proxy(metaWebhookReq);
    assert.equal(metaWebhookRes.status, 200);

    const otherWebhookReq = new NextRequest("https://crm.example.com/api/webhooks/other", {
      method: "POST",
      headers: {
        host: "crm.example.com",
        origin: "https://evil.example.com",
      },
    });
    const otherWebhookRes = await proxy(otherWebhookReq);
    assert.equal(otherWebhookRes.status, 403);
  });

  it("2. GET /api/webhooks/meta returns raw plain-text challenge on valid token and 403 on mismatch", async () => {
    const validReq = new NextRequest(
      "http://localhost:3000/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=route_test_verify_token_123456&hub.challenge=chal_999"
    );
    const validRes = await webhookGet(validReq, { params: Promise.resolve({}) });
    assert.equal(validRes.status, 200);
    assert.equal(validRes.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await validRes.text(), "chal_999");

    const invalidReq = new NextRequest(
      "http://localhost:3000/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal_999"
    );
    const invalidRes = await webhookGet(invalidReq, { params: Promise.resolve({}) });
    assert.equal(invalidRes.status, 403);
  });

  it("3. POST /api/webhooks/meta enforces 1 MB payload limit, rejects bad signatures (401), and accepts valid signed events without session", async () => {
    const oversizedReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-length": String(1024 * 1024 + 10),
        "x-hub-signature-256": "sha256=" + "0".repeat(64),
      },
      body: "{}",
    });
    const oversizedRes = await webhookPost(oversizedReq, { params: Promise.resolve({}) });
    assert.equal(oversizedRes.status, 413);

    const badSigReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=" + "a".repeat(64),
      },
      body: JSON.stringify({ object: "page", entry: [] }),
    });
    const badSigRes = await webhookPost(badSigReq, { params: Promise.resolve({}) });
    assert.equal(badSigRes.status, 401);

    const payloadStr = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "0",
          time: 1730000900,
          changes: [{ field: "leadgen", value: { leadgen_id: "route_test_444", page_id: "0" } }],
        },
      ],
    });
    const sig =
      "sha256=" +
      crypto
        .createHmac("sha256", process.env.META_APP_SECRET!)
        .update(payloadStr, "utf8")
        .digest("hex");

    const validReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": sig,
      },
      body: payloadStr,
    });
    const validRes = await webhookPost(validReq, { params: Promise.resolve({}) });
    assert.equal(validRes.status, 200);
    const json = await validRes.json();
    assert.equal(json.status, true);
    assert.equal(json.data.accepted, true);
  });

  it("4. POST /api/webhooks/meta enforces 1 MB stream cap even without Content-Length header", async () => {
    const chunk = new Uint8Array(600 * 1024).fill(97); // 600 KB x 2 = 1.2 MB
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const streamReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=" + "0".repeat(64),
      },
      body: stream,
      duplex: "half",
    } as NonNullable<ConstructorParameters<typeof NextRequest>[1]>);
    const streamRes = await webhookPost(streamReq, { params: Promise.resolve({}) });
    assert.equal(streamRes.status, 413);
  });

  it("5. Subscription management rejects unauthenticated requests (401) and non-advertising:manage users (403)", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/meta/webhooks/subscriptions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pageExternalId: "123", action: "subscribe" }),
      }
    );
    const res = await subscriptionPost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);

    assert.throws(
      () =>
        assertUserPermission(
          {
            id: "sales-mgr-1",
            name: "Sales Manager",
            email: "mgr@test.local",
            role: { id: 2, name: "Sales Manager", code: "sales_manager" },
            permissions: [ADVERTISING_PERMISSIONS.VIEW, ADVERTISING_PERMISSIONS.ASSIGN],
          } as Parameters<typeof assertUserPermission>[0],
          ADVERTISING_PERMISSIONS.MANAGE
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
  });

  it("6. POST /api/webhooks/meta preserves exact raw bytes for pretty-printed JSON and handles empty bodies safely", async () => {
    const prettyObj = {
      object: "page",
      entry: [
        {
          id: "0",
          time: 1796470100,
          changes: [
            {
              field: "leadgen",
              value: {
                leadgen_id: "route_pretty_1",
                page_id: "444444444444",
                note: "Unicode café ✓",
              },
            },
          ],
        },
      ],
    };
    const prettyRaw = JSON.stringify(prettyObj, null, 2);
    const prettySig =
      "sha256=" +
      crypto
        .createHmac("sha256", process.env.META_APP_SECRET!)
        .update(Buffer.from(prettyRaw, "utf8"))
        .digest("hex");

    const validPrettyReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": prettySig,
      },
      body: prettyRaw,
    });
    const validPrettyRes = await webhookPost(validPrettyReq, { params: Promise.resolve({}) });
    assert.equal(validPrettyRes.status, 200);

    // Signature computed over minified JSON when wire payload is pretty-printed must fail 401
    // and leave 0 DB records
    const rejectedObj = {
      ...prettyObj,
      entry: [
        {
          ...prettyObj.entry[0],
          changes: [
            {
              field: "leadgen",
              value: { leadgen_id: "route_rejected_1", page_id: "444444444444" },
            },
          ],
        },
      ],
    };
    const rejectedPrettyWire = JSON.stringify(rejectedObj, null, 2);
    const minifiedSig =
      "sha256=" +
      crypto
        .createHmac("sha256", process.env.META_APP_SECRET!)
        .update(Buffer.from(JSON.stringify(rejectedObj), "utf8"))
        .digest("hex");

    const mismatchReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": minifiedSig,
      },
      body: rejectedPrettyWire,
    });
    const mismatchRes = await webhookPost(mismatchReq, { params: Promise.resolve({}) });
    assert.equal(mismatchRes.status, 401);

    const rejectedRows = await db
      .select({ id: adWebhookEvents.id })
      .from(adWebhookEvents)
      .where(inArray(adWebhookEvents.eventId, ["meta:leadgen:route_rejected_1"]));
    assert.equal(rejectedRows.length, 0);

    // Empty body handling: unsigned -> 401, validly signed empty body -> 400
    const emptyUnsignedReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      body: "",
    });
    const emptyUnsignedRes = await webhookPost(emptyUnsignedReq, { params: Promise.resolve({}) });
    assert.equal(emptyUnsignedRes.status, 401);

    const emptySig =
      "sha256=" +
      crypto
        .createHmac("sha256", process.env.META_APP_SECRET!)
        .update(Buffer.alloc(0))
        .digest("hex");
    const emptySignedReq = new NextRequest("http://localhost:3000/api/webhooks/meta", {
      method: "POST",
      headers: { "x-hub-signature-256": emptySig },
      body: "",
    });
    const emptySignedRes = await webhookPost(emptySignedReq, { params: Promise.resolve({}) });
    assert.equal(emptySignedRes.status, 400);
  });
});
