import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import {
  metaIncomingLeadsQuerySchema,
  metaLeadRetrieveRequestSchema,
} from "@/features/advertising/schemas/meta-lead.schema";
import { POST as retrievePost } from "./route";
import { GET as incomingGet } from "../incoming/route";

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

describe("Phase 2.6 — Meta Lead Retrieval API Routes, Permissions & Schemas", () => {
  it("rejects unauthenticated POST /api/integrations/meta/leads/retrieve with 401", async () => {
    const req = new NextRequest("http://localhost:3000/api/integrations/meta/leads/retrieve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "process_pending" }),
    });

    const res = await retrievePost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("rejects unauthenticated GET /api/integrations/meta/leads/incoming with 401", async () => {
    const req = new NextRequest("http://localhost:3000/api/integrations/meta/leads/incoming", {
      method: "GET",
    });

    const res = await incomingGet(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("enforces advertising:manage on retrieval and advertising:view on incoming preview", () => {
    const salesRep = makeMockUser("sales_rep", ["leads:view", "leads:create"]);
    const salesManager = makeMockUser("sales_manager", [ADVERTISING_PERMISSIONS.VIEW]);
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

  it("validates metaLeadRetrieveRequestSchema for process_pending and fetch_single", () => {
    const validBatch = metaLeadRetrieveRequestSchema.safeParse({});
    assert.equal(validBatch.success, true);
    if (validBatch.success) {
      assert.equal(validBatch.data.mode, "process_pending");
      assert.equal(validBatch.data.limit, 20);
    }

    const invalidSingle = metaLeadRetrieveRequestSchema.safeParse({
      mode: "fetch_single",
    });
    assert.equal(invalidSingle.success, false);

    const validSingle = metaLeadRetrieveRequestSchema.safeParse({
      mode: "fetch_single",
      leadgenId: "1234567890",
      pageExternalId: "9876543210",
    });
    assert.equal(validSingle.success, true);
  });

  it("validates metaIncomingLeadsQuerySchema defaults and bounds", () => {
    const valid = metaIncomingLeadsQuerySchema.safeParse({
      status: "pending",
      page: "2",
      limit: "25",
    });
    assert.equal(valid.success, true);

    const invalidStatus = metaIncomingLeadsQuerySchema.safeParse({
      status: "unknown_status",
    });
    assert.equal(invalidStatus.success, false);
  });
});
