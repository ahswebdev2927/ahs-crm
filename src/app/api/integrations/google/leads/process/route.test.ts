import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { assertUserPermission } from "@/features/auth/services/authorization.service";
import type { AuthenticatedUserPayload } from "@/features/auth/services/auth.service";
import { googleLeadProcessRequestSchema } from "@/features/advertising/schemas/google-lead.schema";
import { POST as processPost } from "./route";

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

describe("Google Lead Processing API Route, Permissions & Schemas", () => {
  it("rejects unauthenticated POST /api/integrations/google/leads/process with 401", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/integrations/google/leads/process",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "process_pending" }),
      }
    );

    const res = await processPost(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("enforces advertising:manage permission on Google lead processing", () => {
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
      () => assertUserPermission(salesManager, ADVERTISING_PERMISSIONS.MANAGE),
      (err: unknown) => err instanceof AppError && err.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertUserPermission(superAdmin, ADVERTISING_PERMISSIONS.MANAGE)
    );
  });

  it("validates googleLeadProcessRequestSchema for process_pending and process_single", () => {
    const validBatch = googleLeadProcessRequestSchema.safeParse({});
    assert.equal(validBatch.success, true);
    if (validBatch.success) {
      assert.equal(validBatch.data.mode, "process_pending");
      assert.equal(validBatch.data.limit, 20);
      assert.equal(validBatch.data.allowRetryStatuses, true);
    }

    const invalidSingle = googleLeadProcessRequestSchema.safeParse({
      mode: "process_single",
    });
    assert.equal(invalidSingle.success, false);

    const validSingle = googleLeadProcessRequestSchema.safeParse({
      mode: "process_single",
      incomingLeadId: "incoming-123",
      allowRetryStatuses: true,
    });
    assert.equal(validSingle.success, true);
  });
});
