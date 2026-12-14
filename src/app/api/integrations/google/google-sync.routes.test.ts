import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { rateLimits } from "@/db/schema/security";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { GOOGLE_SYNC_RATE_LIMIT } from "@/features/advertising/constants/google.constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { GET as syncGet, POST as syncPost } from "@/app/api/integrations/google/sync/route";
import { proxy } from "@/proxy";

function makeMockUser(roleCode: string, permissions: string[]): AuthenticatedUserPayload {
  return {
    id: `test-user-${roleCode}`,
    name: `Test ${roleCode}`,
    email: `${roleCode}@test.invalid`,
    role: {
      name: roleCode,
      code: roleCode,
    },
    permissions,
  };
}

const TEST_RATE_LIMIT_ID = "test-google-sync-route-rl-user:127.0.0.1";

describe("Google Ads Metadata Sync API Routes, RBAC, Rate Limit & CSRF", () => {
  after(async () => {
    await db
      .delete(rateLimits)
      .where(eq(rateLimits.key, `${GOOGLE_SYNC_RATE_LIMIT.KEY}:${TEST_RATE_LIMIT_ID}`));
  });

  it("enforces advertising:view on GET and advertising:manage on POST", () => {
    const insideSales = makeMockUser("inside_sales", ["leads:view"]);
    const salesManager = makeMockUser("sales_manager", [ADVERTISING_PERMISSIONS.VIEW]);
    const superAdmin = makeMockUser("super_admin", []);

    assert.throws(
      () => assertUserPermission(insideSales, ADVERTISING_PERMISSIONS.VIEW),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.VIEW)
    );
    assert.throws(
      () => assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });

  it("rejects unauthenticated GET and POST requests to /api/integrations/google/sync with 401", async () => {
    const getReq = new NextRequest("http://localhost:3000/api/integrations/google/sync");
    const getRes = await syncGet(getReq, { params: Promise.resolve({}) });
    assert.equal(getRes.status, 401);

    const postReq = new NextRequest("http://localhost:3000/api/integrations/google/sync", {
      method: "POST",
    });
    const postRes = await syncPost(postReq, { params: Promise.resolve({}) });
    assert.equal(postRes.status, 401);
  });

  it("blocks cross-origin CSRF POST requests to /api/integrations/google/sync in proxy", async () => {
    const req = new NextRequest("http://localhost:3000/api/integrations/google/sync", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example",
        cookie: "session_token=fake.jwt.token",
      },
    });
    const res = await proxy(req);
    assert.equal(res.status, 403);
  });

  it("enforces GOOGLE_SYNC_RATE_LIMIT and rejects bursts with 429", async () => {
    const fullKey = `${GOOGLE_SYNC_RATE_LIMIT.KEY}:${TEST_RATE_LIMIT_ID}`;
    await db.delete(rateLimits).where(eq(rateLimits.key, fullKey));

    for (let i = 0; i < GOOGLE_SYNC_RATE_LIMIT.LIMIT; i++) {
      await checkRateLimit({
        key: GOOGLE_SYNC_RATE_LIMIT.KEY,
        identifier: TEST_RATE_LIMIT_ID,
        limit: GOOGLE_SYNC_RATE_LIMIT.LIMIT,
        windowMs: GOOGLE_SYNC_RATE_LIMIT.WINDOW_MS,
      });
    }

    await assert.rejects(
      () =>
        checkRateLimit({
          key: GOOGLE_SYNC_RATE_LIMIT.KEY,
          identifier: TEST_RATE_LIMIT_ID,
          limit: GOOGLE_SYNC_RATE_LIMIT.LIMIT,
          windowMs: GOOGLE_SYNC_RATE_LIMIT.WINDOW_MS,
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 429 &&
        err.errorCode === "TOO_MANY_REQUESTS"
    );
  });
});
