import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as retrievePost } from "./route";
import { GET as incomingGet } from "../incoming/route";
import {
  metaIncomingLeadsQuerySchema,
  metaLeadRetrieveRequestSchema,
} from "@/features/advertising/schemas/meta-lead.schema";

describe("Phase 2.6 — Meta Lead Retrieval API Routes & Schemas", () => {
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
