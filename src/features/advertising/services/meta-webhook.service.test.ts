import crypto from "crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  adWebhookEvents,
  auditLogs,
  customers,
  roles,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors/AppError";
import { encryptSecret } from "../utils/encryption";
import {
  META_CONFIGURED_SCOPES,
  META_LEAD_RETRIEVAL_JOB_TYPE,
} from "../constants/meta.constants";
import { upsertMetaConnection } from "../repositories/meta-connection.repository";
import { saveSelectedMetaAssets } from "./meta-discovery.service";
import {
  getMetaWebhookSubscriptionsStatus,
  manageMetaPageWebhookSubscription,
  processMetaWebhookDelivery,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
} from "./meta-webhook.service";

const TEST_ROLE_ID = 999005;
const TEST_USER_ID = "test-meta-webhook-user-1";
const TEST_CUSTOMER_ID = "test-meta-webhook-cust-1";
const TEST_PAGE_ID = "987654321001";
const TEST_DISCONNECTED_PAGE_ID = "987654321002";
const TEST_TEMP_PAGE_ID = "987654321003";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidWebhookEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = "test_meta_app_secret_value_123456";
  process.env.META_WEBHOOK_VERIFY_TOKEN = "test_meta_verify_token_secret_987";
  process.env.META_GRAPH_API_VERSION = "v27.0";
  process.env.META_REDIRECT_URI = "http://localhost:3000/api/integrations/meta/callback";
  process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID = "999888777666";
  process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

function signBody(rawBody: Buffer, secret = process.env.META_APP_SECRET!): string {
  const hex = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hex}`;
}

async function cleanupFixtures() {
  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.customerId, TEST_CUSTOMER_ID));
  const connIds = conns.map((c) => c.id);

  await db
    .delete(adSyncJobs)
    .where(
      and(
        eq(adSyncJobs.platform, "meta"),
        eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE)
      )
    );
  await db.delete(adWebhookEvents).where(eq(adWebhookEvents.platform, "meta"));

  if (connIds.length > 0) {
    await db
      .delete(adPlatformAccounts)
      .where(inArray(adPlatformAccounts.connectionId, connIds));
    await db
      .delete(adPlatformConnections)
      .where(inArray(adPlatformConnections.id, connIds));
  }

  await db.delete(auditLogs).where(eq(auditLogs.userId, TEST_USER_ID));
  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db.delete(users).where(eq(users.id, TEST_USER_ID));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.5 — Meta Webhook Infrastructure", () => {
  let connectionId = "";
  let pageAccountId = "";
  let tempPageAccountId = "";

  before(async () => {
    setValidWebhookEnv();
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Webhook Role",
      code: "test_meta_webhook_role",
      description: "Test role for Phase 2.5",
    });

    await db.insert(users).values({
      id: TEST_USER_ID,
      name: "Webhook Admin",
      email: "webhook-admin@test.local",
      passwordHash: "hashed",
      roleId: TEST_ROLE_ID,
      status: "active",
    });

    await db.insert(customers).values({
      id: TEST_CUSTOMER_ID,
      name: "Test Meta Webhook Co",
      status: "active",
      ownerId: TEST_USER_ID,
    });

    const conn = await upsertMetaConnection({
      ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER_ID },
      name: "Test Meta Webhook Connection",
      encryptedAccessToken: encryptSecret("user_token_webhook_test"),
      tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      metadataJson: JSON.stringify({
        ownershipType: "client",
        metaUserId: "meta-user-wh-1",
        metaUserName: "Webhook Test Admin",
        grantedScopes: [...META_CONFIGURED_SCOPES],
        dataAccessExpiresAt: Date.now() + 60 * 24 * 3600 * 1000,
        tokenType: "long_lived_user",
      }),
      connectedById: TEST_USER_ID,
    });
    connectionId = conn.id;

    pageAccountId = crypto.randomUUID();
    const disconnectedAccountId = crypto.randomUUID();
    tempPageAccountId = crypto.randomUUID();

    await db.insert(adPlatformAccounts).values([
      {
        id: pageAccountId,
        connectionId,
        platform: "meta",
        assetType: "page",
        externalAccountId: TEST_PAGE_ID,
        name: "AHS Active Lead Page",
        status: "connected",
        accessToken: encryptSecret("page_token_active_1"),
        metadata: JSON.stringify({
          category: "Home Improvement",
          tasks: ["MANAGE", "ADVERTISE"],
          accountStatus: null,
          disableReason: null,
          generalReady: true,
          generalReadinessReason: null,
          leadAdsEligible: true,
          leadAdsEligibilityReason: null,
        }),
      },
      {
        id: disconnectedAccountId,
        connectionId,
        platform: "meta",
        assetType: "page",
        externalAccountId: TEST_DISCONNECTED_PAGE_ID,
        name: "AHS Disconnected Page",
        status: "disconnected",
        accessToken: null,
        metadata: JSON.stringify({
          category: "Home Improvement",
          tasks: ["MANAGE", "ADVERTISE"],
          accountStatus: null,
          disableReason: null,
          generalReady: true,
          generalReadinessReason: null,
          leadAdsEligible: true,
          leadAdsEligibilityReason: null,
        }),
      },
      {
        id: tempPageAccountId,
        connectionId,
        platform: "meta",
        assetType: "page",
        externalAccountId: TEST_TEMP_PAGE_ID,
        name: "AHS Reconnectable Page",
        status: "disconnected",
        accessToken: null,
        metadata: JSON.stringify({
          category: "Home Improvement",
          tasks: ["MANAGE", "ADVERTISE"],
          accountStatus: null,
          disableReason: null,
          generalReady: true,
          generalReadinessReason: null,
          leadAdsEligible: true,
          leadAdsEligibilityReason: null,
        }),
      },
    ]);
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
    await cleanupFixtures();
  });

  it("1. Webhook GET handshake succeeds on matching verify token and works without OAuth-only env vars", () => {
    const savedRedirect = process.env.META_REDIRECT_URI;
    const savedConfigId = process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID;
    delete process.env.META_REDIRECT_URI;
    delete process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID;

    try {
      const challenge = verifyMetaWebhookChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "test_meta_verify_token_secret_987",
          "hub.challenge": "challenge_abc_123",
        })
      );
      assert.equal(challenge, "challenge_abc_123");
    } finally {
      process.env.META_REDIRECT_URI = savedRedirect;
      process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID = savedConfigId;
    }
  });

  it("2. Webhook GET handshake rejects invalid token, invalid mode, or missing configuration", () => {
    assert.throws(
      () =>
        verifyMetaWebhookChallenge(
          new URLSearchParams({
            "hub.mode": "subscribe",
            "hub.verify_token": "wrong_token",
            "hub.challenge": "c1",
          })
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    assert.throws(
      () =>
        verifyMetaWebhookChallenge(
          new URLSearchParams({
            "hub.mode": "unsubscribe",
            "hub.verify_token": "test_meta_verify_token_secret_987",
            "hub.challenge": "c1",
          })
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    const savedVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    try {
      assert.throws(
        () =>
          verifyMetaWebhookChallenge(
            new URLSearchParams({
              "hub.mode": "subscribe",
              "hub.verify_token": "anything",
              "hub.challenge": "c1",
            })
          ),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.errorCode === "META_WEBHOOK_CONFIG_ERROR"
      );
    } finally {
      process.env.META_WEBHOOK_VERIFY_TOKEN = savedVerifyToken;
    }
  });

  it("3. Rejects missing, malformed, tampered-body, and wrong-secret HMAC signatures (401)", async () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: TEST_PAGE_ID,
            time: 1730000000,
            changes: [{ field: "leadgen", value: { leadgen_id: "lg_sig_1", page_id: TEST_PAGE_ID } }],
          },
        ],
      }),
      "utf8"
    );

    await assert.rejects(
      () => processMetaWebhookDelivery(rawBody, null),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );

    await assert.rejects(
      () => processMetaWebhookDelivery(rawBody, "sha256=not-hex"),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );

    const validSig = signBody(rawBody);
    const tamperedBody = Buffer.from(rawBody.toString("utf8").replace("lg_sig_1", "lg_sig_2"), "utf8");
    await assert.rejects(
      () => processMetaWebhookDelivery(tamperedBody, validSig),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );

    const wrongSecretSig = signBody(rawBody, "different_app_secret");
    await assert.rejects(
      () => processMetaWebhookDelivery(rawBody, wrongSecretSig),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );
  });

  it("4. Rejects malformed JSON or invalid top-level payload structure (400)", async () => {
    const badJson = Buffer.from("{invalid-json", "utf8");
    await assert.rejects(
      () => processMetaWebhookDelivery(badJson, signBody(badJson)),
      (err: unknown) => err instanceof AppError && err.statusCode === 400
    );

    const badStructure = Buffer.from(JSON.stringify({ object: "page", entry: [] }), "utf8");
    await assert.rejects(
      () => processMetaWebhookDelivery(badStructure, signBody(badStructure)),
      (err: unknown) => err instanceof AppError && err.statusCode === 400
    );
  });

  it("5. Persists multi-entry & multi-change batch payloads and prevents sequential & concurrent duplicates", async () => {
    const batchPayload = {
      object: "page",
      entry: [
        {
          id: TEST_PAGE_ID,
          time: 1730000100,
          changes: [
            {
              field: "leadgen",
              value: {
                leadgen_id: "lg_batch_101",
                form_id: "form_1",
                page_id: TEST_PAGE_ID,
                ad_id: "ad_1",
                adgroup_id: "adset_1",
                created_time: 1730000100,
              },
            },
            {
              field: "leadgen",
              value: {
                leadgen_id: "lg_batch_102",
                form_id: "form_1",
                page_id: TEST_PAGE_ID,
                created_time: 1730000105,
              },
            },
          ],
        },
        {
          id: TEST_PAGE_ID,
          time: 1730000200,
          changes: [
            {
              field: "feed",
              value: { item: "post", post_id: "post_1" },
            },
          ],
        },
      ],
    };

    const rawBody = Buffer.from(JSON.stringify(batchPayload), "utf8");
    const sig = signBody(rawBody);

    const first = await processMetaWebhookDelivery(rawBody, sig);
    assert.equal(first.queued, 2);
    assert.equal(first.ignored, 1);
    assert.equal(first.duplicates, 0);

    // Sequential duplicate delivery
    const second = await processMetaWebhookDelivery(rawBody, sig);
    assert.equal(second.queued, 0);
    assert.equal(second.ignored, 0);
    assert.equal(second.duplicates, 3);

    // Concurrent duplicate deliveries
    const singleRaw = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: TEST_PAGE_ID,
            time: 1730000300,
            changes: [
              {
                field: "leadgen",
                value: { leadgen_id: "lg_concurrent_201", page_id: TEST_PAGE_ID },
              },
            ],
          },
        ],
      }),
      "utf8"
    );
    const singleSig = signBody(singleRaw);

    const concurrentResults = await Promise.all([
      processMetaWebhookDelivery(singleRaw, singleSig),
      processMetaWebhookDelivery(singleRaw, singleSig),
      processMetaWebhookDelivery(singleRaw, singleSig),
    ]);

    const totalQueued = concurrentResults.reduce((s, r) => s + r.queued, 0);
    assert.equal(totalQueued, 1);

    const jobs = await db
      .select()
      .from(adSyncJobs)
      .where(
        and(
          eq(adSyncJobs.platform, "meta"),
          eq(adSyncJobs.jobType, META_LEAD_RETRIEVAL_JOB_TYPE)
        )
      );
    const matchingJobs = jobs.filter(
      (j) =>
        j.idempotencyKey === "meta:lead_retrieval:lg_batch_101" ||
        j.idempotencyKey === "meta:lead_retrieval:lg_batch_102" ||
        j.idempotencyKey === "meta:lead_retrieval:lg_concurrent_201"
    );
    assert.equal(matchingJobs.length, 3);
    assert.ok(matchingJobs.every((j) => j.status === "pending" && j.webhookEventId));
  });

  it("6. Persists unknown, disconnected, and synthetic events as ignored and promotes ignored event on valid redelivery", async () => {
    const ignoredBatch = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: "0",
            time: 1730000400,
            changes: [
              {
                field: "leadgen",
                value: { leadgen_id: "444444444444", page_id: "0" },
              },
            ],
          },
          {
            id: "999999999999",
            time: 1730000401,
            changes: [
              {
                field: "leadgen",
                value: { leadgen_id: "lg_unknown_page", page_id: "999999999999" },
              },
            ],
          },
          {
            id: TEST_DISCONNECTED_PAGE_ID,
            time: 1730000402,
            changes: [
              {
                field: "leadgen",
                value: { leadgen_id: "lg_disconnected_page", page_id: TEST_DISCONNECTED_PAGE_ID },
              },
            ],
          },
        ],
      }),
      "utf8"
    );

    const ignoredRes = await processMetaWebhookDelivery(ignoredBatch, signBody(ignoredBatch));
    assert.equal(ignoredRes.queued, 0);
    assert.equal(ignoredRes.ignored, 3);

    // Temporarily disconnected page receives webhook -> ignored
    const tempPageRaw = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: TEST_TEMP_PAGE_ID,
            time: 1730000500,
            changes: [
              {
                field: "leadgen",
                value: { leadgen_id: "lg_temp_promote_1", page_id: TEST_TEMP_PAGE_ID },
              },
            ],
          },
        ],
      }),
      "utf8"
    );
    const tempFirst = await processMetaWebhookDelivery(tempPageRaw, signBody(tempPageRaw));
    assert.equal(tempFirst.ignored, 1);
    assert.equal(tempFirst.queued, 0);

    // Reconnect page, then redeliver same leadgen_id -> promotes from ignored to queued and creates 1 job
    await db
      .update(adPlatformAccounts)
      .set({
        status: "connected",
        accessToken: encryptSecret("page_token_reconnected_1"),
      })
      .where(eq(adPlatformAccounts.id, tempPageAccountId));

    const tempRedelivery = await processMetaWebhookDelivery(tempPageRaw, signBody(tempPageRaw));
    assert.equal(tempRedelivery.promoted, 1);
    assert.equal(tempRedelivery.queued, 0);

    const [promotedEvent] = await db
      .select()
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.eventId, "meta:leadgen:lg_temp_promote_1"));
    assert.equal(promotedEvent?.status, "queued");
    assert.equal(promotedEvent?.accountId, tempPageAccountId);

    const [promotedJob] = await db
      .select()
      .from(adSyncJobs)
      .where(eq(adSyncJobs.idempotencyKey, "meta:lead_retrieval:lg_temp_promote_1"));
    assert.equal(promotedJob?.status, "pending");
    assert.equal(promotedJob?.webhookEventId, promotedEvent?.id);

    // Third delivery does not duplicate
    const tempThird = await processMetaWebhookDelivery(tempPageRaw, signBody(tempPageRaw));
    assert.equal(tempThird.duplicates, 1);
    assert.equal(tempThird.promoted, 0);
  });

  it("7. Manages Page subscribed_apps (subscribe, verification failure, unsubscribe) while preserving Phase 2.3/2.4 metadata", async () => {
    let verifyShouldReturnApp = true;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url.includes(`/${TEST_PAGE_ID}/subscribed_apps`)) {
        if (method === "POST") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === "DELETE") {
          verifyShouldReturnApp = false;
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: verifyShouldReturnApp
              ? [
                  {
                    id: process.env.META_APP_ID,
                    name: "AHS CRM",
                    subscribed_fields: ["leadgen"],
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }

      if (url.includes("/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: TEST_PAGE_ID,
                name: "AHS Active Lead Page",
                category: "Home Improvement",
                tasks: ["MANAGE", "ADVERTISE"],
                access_token: "fresh_page_token_after_discovery",
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes("/me/adaccounts")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: { message: "Unexpected URL" } }), { status: 500 });
    }) as typeof fetch;

    const scope = { ownershipType: "client" as const, customerId: TEST_CUSTOMER_ID };

    // Subscribe + verify
    const subRes = await manageMetaPageWebhookSubscription(TEST_USER_ID, scope, {
      pageExternalId: TEST_PAGE_ID,
      action: "subscribe",
    });
    assert.equal(subRes.subscription.status, "subscribed");
    assert.deepEqual(subRes.subscription.subscribedFields, ["leadgen"]);

    // Verify Phase 2.3 metadata preserved alongside webhookSubscription
    const [afterSubRow] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, pageAccountId));
    const parsedAfterSub = JSON.parse(afterSubRow!.metadata!);
    assert.equal(parsedAfterSub.category, "Home Improvement");
    assert.equal(parsedAfterSub.leadAdsEligible, true);
    assert.equal(parsedAfterSub.webhookSubscription.status, "subscribed");

    // Re-saving Meta assets via Phase 2.3 preserves webhookSubscription
    const connUpdatedAt = (
      await db
        .select({ updatedAt: adPlatformConnections.updatedAt })
        .from(adPlatformConnections)
        .where(eq(adPlatformConnections.id, connectionId))
    )[0]!.updatedAt.getTime();

    await saveSelectedMetaAssets(TEST_USER_ID, scope, {
      selectedPageIds: [TEST_PAGE_ID],
      selectedAdAccountIds: [],
      expectedRevision: connUpdatedAt,
    });

    const [afterSaveRow] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, pageAccountId));
    assert.equal(JSON.parse(afterSaveRow!.metadata!).webhookSubscription.status, "subscribed");

    // Verification failure when POST succeeds but GET omits app
    verifyShouldReturnApp = false;
    const failVerifyRes = await manageMetaPageWebhookSubscription(TEST_USER_ID, scope, {
      pageExternalId: TEST_PAGE_ID,
      action: "subscribe",
    });
    assert.equal(failVerifyRes.subscription.status, "verification_failed");

    // Unsubscribe
    const unsubRes = await manageMetaPageWebhookSubscription(TEST_USER_ID, scope, {
      pageExternalId: TEST_PAGE_ID,
      action: "unsubscribe",
    });
    assert.equal(unsubRes.subscription.status, "not_subscribed");

    // Summary DTO check
    const summaryDto = await getMetaWebhookSubscriptionsStatus(scope);
    assert.equal(summaryDto.configured, true);
    assert.ok(summaryDto.summary.eventCounts.total >= 5);
  });

  it("8. Handles expired Page token (Meta code 190) safely during subscription action", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { message: "Error validating access token", code: 190, type: "OAuthException" },
        }),
        { status: 400 }
      )) as typeof fetch;

    const scope = { ownershipType: "client" as const, customerId: TEST_CUSTOMER_ID };

    await assert.rejects(
      () =>
        manageMetaPageWebhookSubscription(TEST_USER_ID, scope, {
          pageExternalId: TEST_PAGE_ID,
          action: "verify",
        }),
      (err: unknown) => err instanceof AppError && err.errorCode === "META_TOKEN_EXPIRED"
    );

    const [pageAfterErr] = await db
      .select({ metadata: adPlatformAccounts.metadata })
      .from(adPlatformAccounts)
      .where(eq(adPlatformAccounts.id, pageAccountId));
    assert.equal(JSON.parse(pageAfterErr!.metadata!).webhookSubscription.status, "error");

    const [connAfterErr] = await db
      .select({ status: adPlatformConnections.status })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, connectionId));
    assert.equal(connAfterErr?.status, "expired");
  });

  it("9. Enforces raw-byte HMAC signature verification across whitespace/formatting variants, empty payloads, and missing secret config without persisting rejected events", async () => {
    await db
      .update(adPlatformConnections)
      .set({ status: "connected", errorMessage: null })
      .where(eq(adPlatformConnections.id, connectionId));

    const payloadObj = {
      object: "page",
      entry: [
        {
          id: TEST_PAGE_ID,
          time: 1796470000,
          changes: [
            {
              field: "leadgen",
              value: {
                ad_id: "1234567890",
                form_id: "9876543210",
                leadgen_id: "lg_pretty_ws_1",
                created_time: 1796470000,
                page_id: TEST_PAGE_ID,
                adgroup_id: "5555555555",
              },
            },
          ],
        },
      ],
    };

    // Pretty-printed JSON signed over exact raw bytes verifies and enqueues cleanly
    const prettyRaw = Buffer.from(JSON.stringify(payloadObj, null, 2), "utf8");
    const prettySig = signBody(prettyRaw);
    assert.doesNotThrow(() => verifyMetaWebhookSignature(prettyRaw, prettySig));

    const prettyRes = await processMetaWebhookDelivery(prettyRaw, prettySig);
    assert.equal(prettyRes.queued, 1);

    // Minified JSON signed over exact minified bytes verifies cleanly as well
    const minifiedRaw = Buffer.from(JSON.stringify(payloadObj), "utf8");
    const minifiedSig = signBody(minifiedRaw);
    assert.doesNotThrow(() => verifyMetaWebhookSignature(minifiedRaw, minifiedSig));

    // Re-serialized / mismatched-whitespace signature against raw body must be rejected (401)
    // and must NEVER create webhook events or sync jobs
    const rejectedPayload = {
      ...payloadObj,
      entry: [
        {
          ...payloadObj.entry[0],
          changes: [
            {
              field: "leadgen",
              value: {
                ...payloadObj.entry[0].changes[0].value,
                leadgen_id: "lg_rejected_never_persisted",
              },
            },
          ],
        },
      ],
    };
    const rejectedPrettyRaw = Buffer.from(JSON.stringify(rejectedPayload, null, 2), "utf8");
    const wrongFormatSig = signBody(Buffer.from(JSON.stringify(rejectedPayload), "utf8"));

    await assert.rejects(
      () => processMetaWebhookDelivery(rejectedPrettyRaw, wrongFormatSig),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );
    await assert.rejects(
      () => processMetaWebhookDelivery(rejectedPrettyRaw, null),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );
    await assert.rejects(
      () => processMetaWebhookDelivery(rejectedPrettyRaw, "bad_prefix=" + "a".repeat(64)),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );

    const rejectedEvents = await db
      .select({ id: adWebhookEvents.id })
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.eventId, "meta:leadgen:lg_rejected_never_persisted"));
    assert.equal(rejectedEvents.length, 0);

    const rejectedJobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.idempotencyKey, "meta:lead_retrieval:lg_rejected_never_persisted"));
    assert.equal(rejectedJobs.length, 0);

    // Empty payload handling: unsigned -> 401, validly signed empty body -> 400 (not 500)
    const emptyBody = Buffer.alloc(0);
    await assert.rejects(
      () => processMetaWebhookDelivery(emptyBody, null),
      (err: unknown) => err instanceof AppError && err.statusCode === 401
    );
    await assert.rejects(
      () => processMetaWebhookDelivery(emptyBody, signBody(emptyBody)),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.errorCode === "META_WEBHOOK_INVALID_PAYLOAD"
    );

    // Missing META_APP_SECRET fails closed with 500 META_WEBHOOK_CONFIG_ERROR
    const savedAppSecret = process.env.META_APP_SECRET;
    delete process.env.META_APP_SECRET;
    try {
      assert.throws(
        () => verifyMetaWebhookSignature(minifiedRaw, minifiedSig),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.errorCode === "META_WEBHOOK_CONFIG_ERROR"
      );
    } finally {
      process.env.META_APP_SECRET = savedAppSecret;
    }

    // Accidental META_APP_SECRET === META_WEBHOOK_VERIFY_TOKEN warns safely without breaking dev/test
    const savedVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    process.env.META_WEBHOOK_VERIFY_TOKEN = process.env.META_APP_SECRET;
    try {
      assert.doesNotThrow(() => verifyMetaWebhookSignature(minifiedRaw, minifiedSig));
    } finally {
      process.env.META_WEBHOOK_VERIFY_TOKEN = savedVerifyToken;
    }
  });

  it("10. Explicitly detects synthetic Meta Dashboard test sample (entry.id=0 + page_id=444444444444) as ignored without creating jobs", async () => {
    const dashboardSampleRaw = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: "0",
            time: 1796469943,
            changes: [
              {
                field: "leadgen",
                value: {
                  ad_id: "444444444",
                  form_id: "444444444444",
                  leadgen_id: "lg_dashboard_sample_0",
                  created_time: 1796469943,
                  page_id: "444444444444",
                  adgroup_id: "444444444444",
                },
              },
            ],
          },
        ],
      }),
      "utf8"
    );

    const res = await processMetaWebhookDelivery(dashboardSampleRaw, signBody(dashboardSampleRaw));
    assert.equal(res.ignored, 1);
    assert.equal(res.queued, 0);

    const [ignoredRow] = await db
      .select()
      .from(adWebhookEvents)
      .where(eq(adWebhookEvents.eventId, "meta:leadgen:lg_dashboard_sample_0"));
    assert.equal(ignoredRow?.status, "ignored");
    assert.equal(ignoredRow?.errorMessage, "Synthetic Meta Dashboard test event (entry_id=0) ignored.");

    const jobs = await db
      .select({ id: adSyncJobs.id })
      .from(adSyncJobs)
      .where(eq(adSyncJobs.idempotencyKey, "meta:lead_retrieval:lg_dashboard_sample_0"));
    assert.equal(jobs.length, 0);
  });
});
