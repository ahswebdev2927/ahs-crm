import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { GET as accountsGet, PUT as accountsPut } from "@/app/api/integrations/google/accounts/route";
import { POST as accountsVerifyPost } from "@/app/api/integrations/google/accounts/verify/route";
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

describe("Phase 3.3 — Google MCC & Child Accounts API Routes & CSRF", () => {
  it("enforces advertising:manage RBAC permission on Google accounts endpoints", () => {
    const salesRep = makeMockUser("inside_sales", ["leads:view"]);
    const salesManager = makeMockUser("sales_manager", [ADVERTISING_PERMISSIONS.VIEW]);
    const superAdmin = makeMockUser("super_admin", []);

    assert.throws(
      () => assertUserPermission(salesRep, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.throws(
      () => assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });
  it("rejects unauthenticated requests to Google accounts GET, PUT, and POST /verify with 401", async () => {
    const getReq = new NextRequest("http://localhost:3000/api/integrations/google/accounts");
    const getRes = await accountsGet(getReq, { params: Promise.resolve({}) });
    assert.equal(getRes.status, 401);

    const putReq = new NextRequest("http://localhost:3000/api/integrations/google/accounts", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ selectedAccountIds: ["1112223334"], expectedRevision: 1000 }),
    });
    const putRes = await accountsPut(putReq, { params: Promise.resolve({}) });
    assert.equal(putRes.status, 401);

    const verifyReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/accounts/verify",
      { method: "POST" }
    );
    const verifyRes = await accountsVerifyPost(verifyReq, { params: Promise.resolve({}) });
    assert.equal(verifyRes.status, 401);
  });

  it("blocks cross-origin CSRF PUT and POST requests to Google account routes in proxy", async () => {
    for (const [method, path] of [
      ["PUT", "/api/integrations/google/accounts"],
      ["POST", "/api/integrations/google/accounts/verify"],
    ] as const) {
      const req = new NextRequest(`http://localhost:3000${path}`, {
        method,
        headers: {
          host: "localhost:3000",
          origin: "https://evil.example",
          cookie: "session_token=fake.jwt.token",
        },
      });
      const res = await proxy(req);
      assert.equal(res.status, 403);
    }
  });
});
