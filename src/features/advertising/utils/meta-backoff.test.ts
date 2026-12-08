import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeMetaRetryBackoffMs } from "./meta-backoff";
import { parseMetaRateLimitHeaders } from "../providers/meta/meta-graph.client";
import {
  META_RATE_LIMIT_BACKOFF_BASE_MS,
  META_RATE_LIMIT_BACKOFF_MAX_MS,
  META_TRANSIENT_BACKOFF_MAX_MS,
} from "../constants/meta.constants";

describe("Phase 2.8 — Meta Backoff & Rate-Limit Header Parsing", () => {
  it("computes exponential backoff capped at 5m for transient errors", () => {
    const attempt0 = computeMetaRetryBackoffMs({ retryCount: 0, jitterRatio: 1 });
    const attempt1 = computeMetaRetryBackoffMs({ retryCount: 1, jitterRatio: 1 });
    const attempt10 = computeMetaRetryBackoffMs({ retryCount: 10, jitterRatio: 1 });

    assert.equal(attempt0, 5_000);
    assert.equal(attempt1, 10_000);
    assert.equal(attempt10, META_TRANSIENT_BACKOFF_MAX_MS);
  });

  it("computes longer backoff capped at 30m for rate limits and honors retryAfterMs", () => {
    const base = computeMetaRetryBackoffMs({
      retryCount: 0,
      isRateLimited: true,
      jitterRatio: 1,
    });
    assert.equal(base, META_RATE_LIMIT_BACKOFF_BASE_MS);

    const withRetryAfter = computeMetaRetryBackoffMs({
      retryCount: 0,
      isRateLimited: true,
      retryAfterMs: 120_000,
      jitterRatio: 1,
    });
    assert.equal(withRetryAfter, 120_000);

    const capped = computeMetaRetryBackoffMs({
      retryCount: 10,
      isRateLimited: true,
      retryAfterMs: 99 * 60_000,
      jitterRatio: 1,
    });
    assert.equal(capped, META_RATE_LIMIT_BACKOFF_MAX_MS);
  });

  it("parses Retry-After seconds and X-Business-Use-Case-Usage headers", () => {
    const h1 = new Headers({ "retry-after": "45" });
    assert.equal(parseMetaRateLimitHeaders(h1), 45_000);

    const h2 = new Headers({
      "x-business-use-case-usage": JSON.stringify({
        "12345": [{ call_count: 100, estimated_time_to_regain_access: 12 }],
      }),
    });
    assert.equal(parseMetaRateLimitHeaders(h2), 12 * 60_000);

    const h3 = new Headers();
    assert.equal(parseMetaRateLimitHeaders(h3), null);
  });
});
