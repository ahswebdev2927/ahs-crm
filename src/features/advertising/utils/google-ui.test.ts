import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatGoogleDateTime,
  formatGoogleTokenCountdown,
  getGoogleErrorOriginBadgeMeta,
  getGoogleJobTypeLabel,
  hasActiveGoogleJobs,
  normalizeGoogleWorkspaceTab,
} from "./google-ui";

describe("Google UI Utilities", () => {
  it("normalizes workspace tab values and defaults unknown values to overview", () => {
    assert.equal(normalizeGoogleWorkspaceTab(null), "overview");
    assert.equal(normalizeGoogleWorkspaceTab(undefined), "overview");
    assert.equal(normalizeGoogleWorkspaceTab("  ACCOUNTS "), "accounts");
    assert.equal(normalizeGoogleWorkspaceTab("campaigns"), "campaigns");
    assert.equal(normalizeGoogleWorkspaceTab("activity"), "activity");
    assert.equal(normalizeGoogleWorkspaceTab("unknown"), "overview");
  });

  it("detects active Google background jobs across pending, running, and retrying", () => {
    assert.equal(hasActiveGoogleJobs(null), false);
    assert.equal(
      hasActiveGoogleJobs({
        jobs: {
          pending: 0,
          running: 0,
          retrying: 0,
          failed: 2,
          completed: 5,
          recentFailed: [],
        },
      }),
      false
    );
    assert.equal(
      hasActiveGoogleJobs({
        jobs: {
          pending: 1,
          running: 0,
          retrying: 0,
          failed: 0,
          completed: 0,
          recentFailed: [],
        },
      }),
      true
    );
    assert.equal(
      hasActiveGoogleJobs({
        jobs: {
          pending: 0,
          running: 0,
          retrying: 1,
          failed: 0,
          completed: 0,
          recentFailed: [],
        },
      }),
      true
    );
  });

  it("maps Google job types to readable labels", () => {
    assert.equal(getGoogleJobTypeLabel("google_metadata_sync"), "Metadata Sync");
    assert.equal(getGoogleJobTypeLabel("google_lead_retrieval"), "Lead Retrieval");
    assert.equal(getGoogleJobTypeLabel("google_lead_processing"), "Lead Processing");
    assert.equal(getGoogleJobTypeLabel("google_reconciliation"), "Lead Reconciliation");
    assert.equal(getGoogleJobTypeLabel("custom_job"), "custom_job");
  });

  it("maps Google vs CRM error origins to distinct badge metadata and remediation hints", () => {
    const oauthMeta = getGoogleErrorOriginBadgeMeta("google_oauth", "consent_revoked");
    assert.equal(oauthMeta.originLabel, "Google OAuth");
    assert.equal(oauthMeta.categoryLabel, "Consent Revoked");
    assert.equal(oauthMeta.severity, "destructive");

    const accessMeta = getGoogleErrorOriginBadgeMeta("google_api", "access_level_error");
    assert.equal(accessMeta.originLabel, "Google Ads API");
    assert.equal(accessMeta.categoryLabel, "Access Level");
    assert.equal(accessMeta.severity, "destructive");

    const rateMeta = getGoogleErrorOriginBadgeMeta("google_api", "rate_limited");
    assert.equal(rateMeta.categoryLabel, "Rate Limited");
    assert.equal(rateMeta.severity, "warning");

    const crmMeta = getGoogleErrorOriginBadgeMeta("crm_processing", "crm_failure");
    assert.equal(crmMeta.originLabel, "CRM Processing");
    assert.equal(crmMeta.severity, "warning");
  });

  it("formats token countdowns and dates safely", () => {
    assert.equal(formatGoogleTokenCountdown(null), "—");
    assert.equal(formatGoogleTokenCountdown(0), "Expired");
    assert.equal(formatGoogleTokenCountdown(90), "1m remaining");
    assert.equal(formatGoogleTokenCountdown(7200), "2h remaining");
    assert.equal(formatGoogleTokenCountdown(172800), "2d remaining");

    assert.equal(formatGoogleDateTime(null), "Never");
    assert.equal(formatGoogleDateTime("invalid-date"), "—");
    assert.notEqual(formatGoogleDateTime("2026-12-18T10:00:00.000Z"), "Never");
  });
});
