import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adCampaignAssignments,
  adCampaigns,
  adPlatformAccounts,
  adPlatformConnections,
  adSyncJobs,
  customers,
  roles,
  users,
} from "@/db/schema";
import { encryptSecret } from "../utils/encryption";
import { META_CONFIGURED_SCOPES, META_SYNC_JOB_TYPE } from "../constants/meta.constants";
import { upsertMetaConnection } from "../repositories/meta-connection.repository";
import { configureCampaignAssignments } from "./lead-assignment.service";
import { getMetaAdvertisingHierarchy, syncMetaMetadata } from "./meta-sync.service";

const TEST_ROLE_ID = 999004;
const TEST_USER_ID = "test-meta-sync-user-1";
const TEST_REP_ID = "test-meta-sync-rep-1";
const TEST_CUSTOMER_ID = "test-meta-sync-cust-1";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setValidMetaEnv() {
  process.env.APP_ENV = "development";
  process.env.META_APP_ID = "111222333444";
  process.env.META_APP_SECRET = "test_meta_app_secret_value_123456";
  process.env.META_GRAPH_API_VERSION = "v27.0";
  process.env.META_REDIRECT_URI = "http://localhost:3000/api/integrations/meta/callback";
  process.env.META_LOGIN_FOR_BUSINESS_CONFIG_ID = "999888777666";
  process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

async function cleanupFixtures() {
  const conns = await db
    .select({ id: adPlatformConnections.id })
    .from(adPlatformConnections)
    .where(eq(adPlatformConnections.customerId, TEST_CUSTOMER_ID));
  const connIds = conns.map((c) => c.id);

  if (connIds.length > 0) {
    await db.delete(adPlatformAccounts).where(inArray(adPlatformAccounts.connectionId, connIds));
    await db.delete(adPlatformConnections).where(inArray(adPlatformConnections.id, connIds));
  }

  await db
    .delete(adSyncJobs)
    .where(and(eq(adSyncJobs.platform, "meta"), eq(adSyncJobs.jobType, META_SYNC_JOB_TYPE)));

  await db.delete(customers).where(eq(customers.id, TEST_CUSTOMER_ID));
  await db.delete(users).where(inArray(users.id, [TEST_USER_ID, TEST_REP_ID]));
  await db.delete(roles).where(eq(roles.id, TEST_ROLE_ID));
}

describe("Phase 2.4 - Meta Advertising Metadata Synchronization", () => {
  let connectionId = "";
  let pageAccountId = "";
  let adAccountId = "";

  before(async () => {
    setValidMetaEnv();
    await cleanupFixtures();

    await db.insert(roles).values({
      id: TEST_ROLE_ID,
      name: "Test Sync Role",
      code: "test_meta_sync_role",
      description: "Test role for Phase 2.4",
    });

    await db.insert(users).values([
      {
        id: TEST_USER_ID,
        name: "Sync Admin",
        email: "sync-admin@test.local",
        passwordHash: "hashed",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
      {
        id: TEST_REP_ID,
        name: "Sync Rep",
        email: "sync-rep@test.local",
        passwordHash: "hashed",
        roleId: TEST_ROLE_ID,
        status: "active",
      },
    ]);

    await db.insert(customers).values({
      id: TEST_CUSTOMER_ID,
      name: "Test Meta Sync Co",
      status: "active",
      ownerId: TEST_USER_ID,
    });

    const encryptedUserToken = encryptSecret("user_token_sync_123");
    const encryptedPageToken = encryptSecret("page_token_sync_123");
    assert.ok(encryptedUserToken);
    assert.ok(encryptedPageToken);

    const conn = await upsertMetaConnection({
      ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER_ID },
      name: "Meta Sync Test",
      encryptedAccessToken: encryptedUserToken,
      tokenExpiresAt: new Date(Date.now() + 86_400_000),
      metadataJson: JSON.stringify({
        ownershipType: "client",
        metaUserId: "meta-user-sync-1",
        metaUserName: "Sync Tester",
        grantedScopes: [...META_CONFIGURED_SCOPES],
        dataAccessExpiresAt: Date.now() + 86_400_000,
        tokenType: "long_lived_user",
      }),
      connectedById: TEST_USER_ID,
    });
    connectionId = conn.id;

    pageAccountId = "test-page-acc-sync-1";
    adAccountId = "test-ad-acc-sync-1";

    await db.insert(adPlatformAccounts).values([
      {
        id: pageAccountId,
        connectionId,
        platform: "meta",
        assetType: "page",
        externalAccountId: "page_1001",
        externalBusinessId: "biz_9001",
        businessName: "AHS Business",
        name: "AHS Solar Page",
        status: "connected",
        accessToken: encryptedPageToken,
      },
      {
        id: adAccountId,
        connectionId,
        platform: "meta",
        assetType: "ad_account",
        externalAccountId: "act_2001",
        externalBusinessId: "biz_9001",
        businessName: "AHS Business",
        name: "AHS Main Ad Account",
        currency: "INR",
        status: "connected",
        accessToken: null,
      },
    ]);
  });

  after(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = ORIGINAL_ENV;
    await cleanupFixtures();
  });

  it("syncs full hierarchy idempotently and preserves assignment rules on re-sync", async () => {
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/page_1001/leadgen_forms")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "form_1", name: "Solar Quote Form", status: "ACTIVE", locale: "en_US" }],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/campaigns")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "camp_1", name: "Summer Solar", status: "ACTIVE", objective: "OUTCOME_LEADS" },
              { id: "camp_2", name: "Winter Rooftop", status: "PAUSED", objective: "OUTCOME_LEADS" },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/adsets")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "set_1", name: "Chennai Owners", status: "ACTIVE", campaign_id: "camp_1" }],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/ads")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ad_1",
                name: "Video Ad 1",
                status: "ACTIVE",
                adset_id: "set_1",
                creative: {
                  id: "cr_1",
                  object_story_spec: {
                    link_data: { call_to_action: { value: { lead_gen_form_id: "form_1" } } },
                  },
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    const first = await syncMetaMetadata(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(first.status, "completed");
    assert.equal(first.summary.campaignsUpserted, 2);
    assert.equal(first.summary.adSetsUpserted, 1);
    assert.equal(first.summary.adsUpserted, 1);
    assert.equal(first.summary.leadFormsUpserted, 1);

    const hierarchy1 = await getMetaAdvertisingHierarchy({
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    const camp1 = hierarchy1.adAccounts[0].campaigns.find((c) => c.externalCampaignId === "camp_1");
    assert.ok(camp1);
    const ad1 = camp1.adSets[0].ads[0];
    assert.equal(ad1.externalFormId, "form_1");
    assert.ok(ad1.leadFormId);

    // Attach campaign & ad assignment rules
    await configureCampaignAssignments({
      campaignId: camp1.id,
      adId: null,
      mode: "override",
      method: "single",
      rules: [{ userId: TEST_REP_ID, allocatedPercentage: 100, isActive: true }],
    });

    // Re-sync and verify zero duplicates and preserved rules
    const second = await syncMetaMetadata(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(second.status, "completed");

    const campaignsInDb = await db
      .select()
      .from(adCampaigns)
      .where(eq(adCampaigns.accountId, adAccountId));
    assert.equal(campaignsInDb.length, 2);

    const rulesInDb = await db
      .select()
      .from(adCampaignAssignments)
      .where(eq(adCampaignAssignments.campaignId, camp1.id));
    assert.equal(rulesInDb.length, 1);
    assert.equal(rulesInDb[0].userId, TEST_REP_ID);
  });

  it("soft-archives missing entities on complete sync and reactivates without duplicating", async () => {
    // Missing camp_2 in this complete sync -> should archive camp_2
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/page_1001/leadgen_forms")) {
        return new Response(
          JSON.stringify({ data: [{ id: "form_1", name: "Solar Quote Form", status: "ACTIVE" }] }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/campaigns")) {
        return new Response(
          JSON.stringify({ data: [{ id: "camp_1", name: "Summer Solar", status: "ACTIVE" }] }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/adsets")) {
        return new Response(
          JSON.stringify({ data: [{ id: "set_1", name: "Chennai Owners", status: "ACTIVE", campaign_id: "camp_1" }] }),
          { status: 200 }
        );
      }
      if (url.includes("/act_2001/ads")) {
        return new Response(
          JSON.stringify({ data: [{ id: "ad_1", name: "Video Ad 1", status: "ACTIVE", adset_id: "set_1" }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    const res = await syncMetaMetadata(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(res.summary.archivedEntities, 1);

    const [archivedCamp] = await db
      .select()
      .from(adCampaigns)
      .where(and(eq(adCampaigns.accountId, adAccountId), eq(adCampaigns.externalCampaignId, "camp_2")));
    assert.equal(archivedCamp.status, "ARCHIVED");

    // Now Meta returns camp_2 again -> reactivated without duplicate
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/act_2001/campaigns")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "camp_1", name: "Summer Solar", status: "ACTIVE" },
              { id: "camp_2", name: "Winter Rooftop", status: "ACTIVE" },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    await syncMetaMetadata(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });

    const [reactivated] = await db
      .select()
      .from(adCampaigns)
      .where(and(eq(adCampaigns.accountId, adAccountId), eq(adCampaigns.externalCampaignId, "camp_2")));
    assert.equal(reactivated.id, archivedCamp.id);
    assert.equal(reactivated.status, "ACTIVE");
  });

  it("enforces DB concurrency lock and safely recovers expired leases", async () => {
    const activeJobId = "test-active-lock-job";
    await db.insert(adSyncJobs).values({
      id: activeJobId,
      platform: "meta",
      jobType: META_SYNC_JOB_TYPE,
      status: "running",
      lockOwnerId: "other-worker",
      startedAt: new Date(),
      heartbeatAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    await assert.rejects(
      () =>
        syncMetaMetadata(TEST_USER_ID, {
          ownershipType: "client",
          customerId: TEST_CUSTOMER_ID,
        }),
      (err: unknown) =>
        err instanceof Error && "errorCode" in err && err.errorCode === "META_SYNC_IN_PROGRESS"
    );

    // Expire the lease -> next sync must recover it cleanly
    await db
      .update(adSyncJobs)
      .set({ leaseExpiresAt: new Date(Date.now() - 10_000) })
      .where(eq(adSyncJobs.id, activeJobId));

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200 })) as typeof fetch;

    const recovered = await syncMetaMetadata(TEST_USER_ID, {
      ownershipType: "client",
      customerId: TEST_CUSTOMER_ID,
    });
    assert.equal(recovered.recoveredStaleLock, true);

    const [oldJob] = await db.select().from(adSyncJobs).where(eq(adSyncJobs.id, activeJobId));
    assert.equal(oldJob.status, "failed");
  });
});
