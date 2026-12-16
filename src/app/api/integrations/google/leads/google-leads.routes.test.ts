import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import {
  googleIncomingLeadsQuerySchema,
  googleLeadRetrieveRequestSchema,
} from "@/features/advertising/schemas/google-lead.schema";
import { POST as retrievePost } from "./retrieve/route";
import { GET as incomingGet } from "./incoming/route";

function makeMockUser(
  roleCode: string,
  permissions: string[]
): AuthenticatedUserPayload {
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

describe("Google Lead Retrieval API Routes, Permissions & Schemas", () => {
  it("rejects unauthenticated POST /api/integrations/google/leads/retrieve with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/google/leads/retrieve",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "process_pending" }),
      }
    );

    const res = await retrievePost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("rejects unauthenticated GET /api/integrations/google/leads/incoming with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/google/leads/incoming",
      {
        method: "GET",
      }
    );

    const res = await incomingGet(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("enforces advertising:manage on retrieval and advertising:view on incoming preview", () => {
    const salesRep = makeMockUser("sales_rep", ["leads:view", "leads:create"]);
    const salesManager = makeMockUser("sales_manager", [
      ADVERTISING_PERMISSIONS.VIEW,
    ]);
    const superAdmin = makeMockUser("super_admin", []);

    assert.throws(
      () => assertUserPermission(salesRep, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.throws(
      () => assertUserPermission(salesRep, ADVERTISING_PERMISSIONS.VIEW),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );

    assert.throws(
      () => assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.VIEW)
    );

    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.VIEW)
    );
  });

  it("validates googleLeadRetrieveRequestSchema and googleIncomingLeadsQuerySchema", () => {
    const validBatch = googleLeadRetrieveRequestSchema.safeParse({});
    assert.equal(validBatch.success, true);
    if (validBatch.success) {
      assert.equal(validBatch.data.mode, "process_pending");
      assert.equal(validBatch.data.limit, 20);
    }

    const invalidSingle = googleLeadRetrieveRequestSchema.safeParse({
      mode: "fetch_single",
    });
    assert.equal(invalidSingle.success, false);

    const validSingle = googleLeadRetrieveRequestSchema.safeParse({
      mode: "fetch_single",
      leadId: "lead-123",
      accountId: "acc-1",
    });
    assert.equal(validSingle.success, true);

    const invalidQuery = googleIncomingLeadsQuerySchema.safeParse({
      status: "unknown",
    });
    assert.equal(invalidQuery.success, false);
  });
});
