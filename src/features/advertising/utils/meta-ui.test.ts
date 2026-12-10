import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatMetaDateTime,
  formatTokenCountdown,
  getMetaJobTypeLabel,
  hasActiveMetaJobs,
  normalizeMetaWorkspaceTab,
  sumMetaJobStatusCounts,
} from "./meta-ui";

describe("Phase 2.9 — Meta UI Helpers", () => {
  it("detects active pending or running jobs across job types", () => {
    assert.equal(hasActiveMetaJobs(undefined), false);
    assert.equal(hasActiveMetaJobs({}), false);
    assert.equal(
      hasActiveMetaJobs({
        meta_reconciliation: { completed: 3, failed: 1 },
      }),
      false
    );
    assert.equal(
      hasActiveMetaJobs({
        meta_reconciliation: { pending: 1, completed: 3 },
      }),
      true
    );
    assert.equal(
      hasActiveMetaJobs({
        meta_lead_retrieval: { running: 2 },
      }),
      true
    );
  });

  it("sums job status counts safely with missing buckets", () => {
    const totals = sumMetaJobStatusCounts({
      meta_lead_retrieval: { pending: 2, completed: 5 },
      meta_reconciliation: { running: 1, failed: 3 },
    });

    assert.deepEqual(totals, {
      pending: 2,
      running: 1,
      completed: 5,
      failed: 3,
    });
  });

  it("formats token expiry countdowns and handles expired or null values", () => {
    assert.equal(formatTokenCountdown(null), "—");
    assert.equal(formatTokenCountdown(undefined), "—");
    assert.equal(formatTokenCountdown(0), "Expired");
    assert.equal(formatTokenCountdown(-120), "Expired");
    assert.equal(formatTokenCountdown(180), "3m remaining");
    assert.equal(formatTokenCountdown(7200), "2h remaining");
    assert.equal(formatTokenCountdown(86400 * 14), "14d remaining");
  });

  it("formats dates safely for null, invalid, Date, and ISO strings", () => {
    assert.equal(formatMetaDateTime(null), "Never");
    assert.equal(formatMetaDateTime("not-a-date"), "—");
    assert.notEqual(formatMetaDateTime(new Date("2026-12-08T10:00:00Z")), "—");
    assert.notEqual(formatMetaDateTime("2026-12-08T10:00:00Z"), "—");
  });

  it("maps known Meta job types to readable labels", () => {
    assert.equal(getMetaJobTypeLabel("meta_reconciliation"), "Lead Reconciliation");
    assert.equal(getMetaJobTypeLabel("meta_lead_retrieval"), "Lead Retrieval");
    assert.equal(getMetaJobTypeLabel("unknown_job"), "unknown_job");
  });

  it("normalizes Meta workspace tab query values safely", () => {
    assert.equal(normalizeMetaWorkspaceTab(undefined), "overview");
    assert.equal(normalizeMetaWorkspaceTab(null), "overview");
    assert.equal(normalizeMetaWorkspaceTab(""), "overview");
    assert.equal(normalizeMetaWorkspaceTab("invalid"), "overview");
    assert.equal(normalizeMetaWorkspaceTab("ASSETS"), "assets");
    assert.equal(normalizeMetaWorkspaceTab(" campaigns "), "campaigns");
    assert.equal(normalizeMetaWorkspaceTab("activity"), "activity");
  });
});
