import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { GET as cronGet } from "@/app/api/cron/google-reconciliation/route";
import { POST as reconcilePost } from "./reconcile/route";
import { POST as retryPost } from "./jobs/retry/route";

function makeMockUser(
  roleCode: string,
  permissions: string[]
): AuthenticatedUserPayload {
  return {
    id: `test-user-${roleCode}`,
    name: `Test ${roleCode}`,
    email: `${roleCode}@test.invalid`,
    role: { name: roleCode, code: roleCode },
    permissions,
  };
}

describe("Google Recovery & Reconciliation API Routes", () => {
  it("rejects unauthorized cron requests to /api/cron/google-reconciliation with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/cron/google-reconciliation",
      { method: "GET" }
    );
    const res = await cronGet(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("rejects unauthenticated POST /api/integrations/google/reconcile with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/google/reconcile",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ownershipType: "ahs" }),
      }
    );
    const res = await reconcilePost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("rejects unauthenticated POST /api/integrations/google/jobs/retry with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/google/jobs/retry",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "bulk" }),
      }
    );
    const res = await retryPost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("enforces advertising:manage permission for Google recovery actions", () => {
    const salesManager = makeMockUser("sales_manager", [
      ADVERTISING_PERMISSIONS.VIEW,
    ]);
    const superAdmin = makeMockUser("super_admin", []);

    assert.throws(
      () => assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });
});
