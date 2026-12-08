import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as cronGet } from "@/app/api/cron/meta-reconciliation/route";
import { GET as healthGet } from "@/app/api/integrations/meta/health/route";
import { POST as retryPost } from "@/app/api/integrations/meta/jobs/retry/route";
import { POST as reconcilePost } from "@/app/api/integrations/meta/reconcile/route";
import {
  metaReconcileRequestSchema,
  metaRetryJobsRequestSchema,
} from "@/features/advertising/schemas/meta-recovery.schema";

describe("Phase 2.8 — Meta Recovery & Health API Routes", () => {
  it("rejects unauthorized cron reconciliation requests with 401", async () => {
    const req = new NextRequest("http://localhost:3000/api/cron/meta-reconciliation", {
      method: "GET",
      headers: { "x-cron-secret": "wrong-secret" },
    });
    const res = await cronGet(req, { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
  });

  it("rejects unauthenticated requests to health, retry, and reconcile routes with 401", async () => {
    const hReq = new NextRequest("http://localhost:3000/api/integrations/meta/health");
    const hRes = await healthGet(hReq, { params: Promise.resolve({}) });
    assert.equal(hRes.status, 401);

    const rReq = new NextRequest("http://localhost:3000/api/integrations/meta/jobs/retry", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "bulk" }),
    });
    const rRes = await retryPost(rReq, { params: Promise.resolve({}) });
    assert.equal(rRes.status, 401);

    const recReq = new NextRequest("http://localhost:3000/api/integrations/meta/reconcile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const recRes = await reconcilePost(recReq, { params: Promise.resolve({}) });
    assert.equal(recRes.status, 401);
  });

  it("validates metaRetryJobsRequestSchema and metaReconcileRequestSchema", () => {
    assert.equal(metaRetryJobsRequestSchema.safeParse({ mode: "single" }).success, false);
    assert.equal(
      metaRetryJobsRequestSchema.safeParse({
        mode: "single",
        jobId: "11111111-1111-4111-8111-111111111111",
      }).success,
      true
    );
    assert.equal(
      metaRetryJobsRequestSchema.safeParse({ mode: "bulk", jobType: "meta_lead_retrieval" }).success,
      true
    );

    assert.equal(
      metaReconcileRequestSchema.safeParse({ ownershipType: "client" }).success,
      false
    );
    assert.equal(metaReconcileRequestSchema.safeParse({ lookbackHours: 48 }).success, true);
  });
});
