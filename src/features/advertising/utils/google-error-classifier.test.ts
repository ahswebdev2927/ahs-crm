import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "@/lib/errors/AppError";
import { GoogleAdsApiError } from "../providers/google/google-ads.client";
import { GoogleOAuthError } from "../providers/google/google-oauth.client";
import {
  classifyGoogleIntegrationError,
  classifyPersistedErrorMessage,
  computeGoogleRetryBackoffMs,
} from "./google-error-classifier";

describe("Google Error Classifier", () => {
  it("classifies CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION as google_api access_level_error (non-retryable)", () => {
    const err = new GoogleAdsApiError(
      "Google Cloud project API access level does not permit accessing this account.",
      403,
      "GOOGLE_CLOUD_PROJECT_ACCESS_DENIED",
      {
        googleStatus: "PERMISSION_DENIED",
        googleErrorReason: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
        isAccessLevelError: true,
      }
    );

    const classified = classifyGoogleIntegrationError(err);
    assert.equal(classified.origin, "google_api");
    assert.equal(classified.category, "access_level_error");
    assert.equal(classified.isAccessLevelError, true);
    assert.equal(classified.retryable, false);
    assert.equal(classified.requiresReauthorization, false);
  });

  it("classifies child-account USER_PERMISSION_DENIED as google_api permission_denied (non-retryable)", () => {
    const err = new GoogleAdsApiError(
      "The authorized Google account does not have permission.",
      403,
      "GOOGLE_ADS_PERMISSION_DENIED",
      {
        googleStatus: "PERMISSION_DENIED",
        googleErrorReason: "USER_PERMISSION_DENIED",
        isPermissionDenied: true,
      }
    );

    const classified = classifyGoogleIntegrationError(err);
    assert.equal(classified.origin, "google_api");
    assert.equal(classified.category, "permission_denied");
    assert.equal(classified.isPermissionDenied, true);
    assert.equal(classified.retryable, false);
  });

  it("classifies RESOURCE_EXHAUSTED rate limit as retryable with retryAfterMs", () => {
    const err = new GoogleAdsApiError(
      "Google Ads API rate limit reached.",
      429,
      "GOOGLE_ADS_RATE_LIMITED",
      {
        googleStatus: "RESOURCE_EXHAUSTED",
        isRateLimited: true,
        isTransient: true,
        retryAfterMs: 45_000,
      }
    );

    const classified = classifyGoogleIntegrationError(err);
    assert.equal(classified.origin, "google_api");
    assert.equal(classified.category, "rate_limited");
    assert.equal(classified.isRateLimited, true);
    assert.equal(classified.retryable, true);
    assert.equal(classified.retryAfterMs, 45_000);

    const backoff = computeGoogleRetryBackoffMs({
      retryCount: 0,
      isRateLimited: true,
      retryAfterMs: classified.retryAfterMs,
      jitterRatio: 1,
    });
    assert.ok(backoff >= 45_000);
  });

  it("classifies revoked OAuth consent as google_oauth requiring reauthorization", () => {
    const err = new GoogleOAuthError(
      "Token has been expired or revoked.",
      401,
      "GOOGLE_CONSENT_REVOKED",
      { isInvalidGrant: true }
    );

    const classified = classifyGoogleIntegrationError(err);
    assert.equal(classified.origin, "google_oauth");
    assert.equal(classified.category, "consent_revoked");
    assert.equal(classified.requiresReauthorization, true);
    assert.equal(classified.retryable, false);
  });

  it("distinguishes CRM lead processing errors from Google API errors", () => {
    const crmErr = new AppError("Failed to assign lead stage", 500, "INTERNAL_ERROR");
    const classified = classifyGoogleIntegrationError(crmErr, {
      jobType: "google_lead_processing",
    });

    assert.equal(classified.origin, "crm_processing");
    assert.equal(classified.category, "crm_failure");
    assert.equal(classified.retryable, true);

    const persisted = classifyPersistedErrorMessage(
      "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION: Test access only",
      { jobType: "google_lead_retrieval" }
    );
    assert.equal(persisted.origin, "google_api");
    assert.equal(persisted.category, "access_level_error");
  });
});
