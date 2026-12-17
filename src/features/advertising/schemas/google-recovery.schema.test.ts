import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  googleReconcileRequestSchema,
  googleRetryJobsRequestSchema,
} from "./google-recovery.schema";

describe("Google Recovery Zod Schemas", () => {
  it("validates googleReconcileRequestSchema defaults and client customerId requirement", () => {
    const validAhs = googleReconcileRequestSchema.safeParse({});
    assert.equal(validAhs.success, true);
    if (validAhs.success) {
      assert.equal(validAhs.data.ownershipType, "ahs");
      assert.equal(validAhs.data.runImmediately, false);
    }

    const missingClientId = googleReconcileRequestSchema.safeParse({
      ownershipType: "client",
    });
    assert.equal(missingClientId.success, false);

    const outOfRangeLookback = googleReconcileRequestSchema.safeParse({
      lookbackHours: 500,
    });
    assert.equal(outOfRangeLookback.success, false);
  });

  it("validates googleRetryJobsRequestSchema single vs bulk modes", () => {
    const missingJobId = googleRetryJobsRequestSchema.safeParse({
      mode: "single",
    });
    assert.equal(missingJobId.success, false);

    const validBulk = googleRetryJobsRequestSchema.safeParse({
      mode: "bulk",
      jobType: "google_lead_retrieval",
      limit: 10,
      runImmediately: true,
    });
    assert.equal(validBulk.success, true);
  });
});
