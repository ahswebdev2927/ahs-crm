import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { customers, oauthStates, roles, users } from "@/db/schema";
import { platformOwnershipScopeSchema } from "../schemas/oauth-scope.schema";
import {
  consumeOAuthStateAtomically,
  createOAuthStateRecord,
  purgeExpiredOAuthStates,
} from "./oauth-state.repository";

const TEST_ROLE_ID = 999032;
const TEST_USER_A = "test-oauth-state-user-a";
const TEST_USER_B = "test-oauth-state-user-b";
const TEST_CUSTOMER = "test-oauth-state-cust-1";

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

describe("Phase 3.2 — Shared Ownership Scope & OAuth State Repository Tests", () => {
  before(async () => {
    await db
      .insert(roles)
      .values({
        id: TEST_ROLE_ID,
        name: "Test OAuth State Role",
        code: "test_oauth_state_role",
        description: "Test role",
      })
      .onConflictDoNothing();

    for (const [id, email] of [
      [TEST_USER_A, "oauth-state-a@ahs.local"],
      [TEST_USER_B, "oauth-state-b@ahs.local"],
    ]) {
      await db
        .insert(users)
        .values({
          id,
          name: `User ${id}`,
          email,
          passwordHash: "hash",
          roleId: TEST_ROLE_ID,
          status: "active",
        })
        .onConflictDoNothing();
    }

    await db
      .insert(customers)
      .values({
        id: TEST_CUSTOMER,
        name: "OAuth State Test Customer",
        status: "active",
        ownerId: TEST_USER_A,
      })
      .onConflictDoNothing();
  });

  after(async () => {
    await db
      .delete(oauthStates)
      .where(inArray(oauthStates.userId, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(customers)
      .where(inArray(customers.id, [TEST_CUSTOMER]));
    await db
      .delete(users)
      .where(inArray(users.id, [TEST_USER_A, TEST_USER_B]));
    await db
      .delete(roles)
      .where(inArray(roles.id, [TEST_ROLE_ID]));
  });

  it("validates ownership scope invariants", () => {
    assert.deepEqual(
      platformOwnershipScopeSchema.parse({ ownershipType: "ahs", customerId: null }),
      { ownershipType: "ahs", customerId: null }
    );
    assert.deepEqual(
      platformOwnershipScopeSchema.parse({ ownershipType: "client", customerId: TEST_CUSTOMER }),
      { ownershipType: "client", customerId: TEST_CUSTOMER }
    );
    assert.throws(() =>
      platformOwnershipScopeSchema.parse({ ownershipType: "ahs", customerId: TEST_CUSTOMER })
    );
    assert.throws(() =>
      platformOwnershipScopeSchema.parse({ ownershipType: "client", customerId: null })
    );
  });

  it("isolates OAuth state consumption by provider, user, and ownership scope", async () => {
    const now = Date.now();
    const googleNonceHash = sha256("google-nonce-" + crypto.randomUUID());

    await createOAuthStateRecord({
      id: crypto.randomUUID(),
      provider: "google",
      nonceHash: googleNonceHash,
      userId: TEST_USER_A,
      ownershipScope: { ownershipType: "ahs", customerId: null },
      expiresAt: now + 60_000,
      createdAt: now,
    });

    // Wrong provider ("meta") must not consume a "google" nonce
    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "meta",
        nonceHash: googleNonceHash,
        userId: TEST_USER_A,
        ownershipScope: { ownershipType: "ahs", customerId: null },
        now: now + 100,
      }),
      false
    );

    // Wrong user must not consume
    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "google",
        nonceHash: googleNonceHash,
        userId: TEST_USER_B,
        ownershipScope: { ownershipType: "ahs", customerId: null },
        now: now + 100,
      }),
      false
    );

    // Wrong scope ("client") must not consume an "ahs" nonce
    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "google",
        nonceHash: googleNonceHash,
        userId: TEST_USER_A,
        ownershipScope: { ownershipType: "client", customerId: TEST_CUSTOMER },
        now: now + 100,
      }),
      false
    );

    // Exact match consumes once; replay fails
    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "google",
        nonceHash: googleNonceHash,
        userId: TEST_USER_A,
        ownershipScope: { ownershipType: "ahs", customerId: null },
        now: now + 100,
      }),
      true
    );
    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "google",
        nonceHash: googleNonceHash,
        userId: TEST_USER_A,
        ownershipScope: { ownershipType: "ahs", customerId: null },
        now: now + 200,
      }),
      false
    );
  });

  it("rejects expired nonces and purges expired states", async () => {
    const now = Date.now();
    const expiredHash = sha256("expired-google-nonce-" + crypto.randomUUID());

    await createOAuthStateRecord({
      id: crypto.randomUUID(),
      provider: "google",
      nonceHash: expiredHash,
      userId: TEST_USER_A,
      ownershipScope: { ownershipType: "ahs", customerId: null },
      expiresAt: now - 1_000,
      createdAt: now - 10_000,
    });

    assert.equal(
      await consumeOAuthStateAtomically({
        provider: "google",
        nonceHash: expiredHash,
        userId: TEST_USER_A,
        ownershipScope: { ownershipType: "ahs", customerId: null },
        now,
      }),
      false
    );

    await purgeExpiredOAuthStates(now);
  });
});
