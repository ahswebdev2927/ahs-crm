import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { fetchMetaGraphJson, MetaGraphError } from "./meta-graph.client";

const dummySchema = z.object({ id: z.string() });

async function withMockedFetch(
  mockImpl: typeof globalThis.fetch,
  fn: () => Promise<void>
) {
  const original = globalThis.fetch;
  globalThis.fetch = mockImpl;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

describe("Phase 2.8 — Meta Graph Client Error Classification", () => {
  it("classifies code 190 (non-458) as META_TOKEN_EXPIRED", async () => {
    await withMockedFetch(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 190, error_subcode: 463, message: "Expired" } }),
          { status: 401, headers: { "content-type": "application/json" } }
        ),
      async () => {
        await assert.rejects(
          () =>
            fetchMetaGraphJson("https://graph.facebook.com/v27.0/me", dummySchema, {
              allowRetry: false,
              operation: "test token expiry",
            }),
          (err: unknown) =>
            err instanceof MetaGraphError &&
            err.errorCode === "META_TOKEN_EXPIRED" &&
            err.isTokenExpired === true &&
            err.isPermissionRevoked === false
        );
      }
    );
  });

  it("classifies code 190 subcode 458 and codes 10/200 as META_PERMISSION_REVOKED", async () => {
    for (const payload of [
      { code: 190, error_subcode: 458, message: "App not authorized" },
      { code: 10, message: "Permission denied" },
      { code: 200, message: "Permissions error" },
    ]) {
      await withMockedFetch(
        async () =>
          new Response(JSON.stringify({ error: payload }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
        async () => {
          await assert.rejects(
            () =>
              fetchMetaGraphJson("https://graph.facebook.com/v27.0/me", dummySchema, {
                allowRetry: false,
                operation: "test permission",
              }),
            (err: unknown) =>
              err instanceof MetaGraphError &&
              err.errorCode === "META_PERMISSION_REVOKED" &&
              err.isPermissionRevoked === true &&
              err.isTokenExpired === false
          );
        }
      );
    }
  });

  it("classifies HTTP 429 / code 17 as META_GRAPH_API_RATE_LIMITED and extracts Retry-After", async () => {
    await withMockedFetch(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 17, message: "User request limit reached" } }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "90",
            },
          }
        ),
      async () => {
        await assert.rejects(
          () =>
            fetchMetaGraphJson("https://graph.facebook.com/v27.0/me", dummySchema, {
              allowRetry: false,
              operation: "test rate limit",
            }),
          (err: unknown) =>
            err instanceof MetaGraphError &&
            err.errorCode === "META_GRAPH_API_RATE_LIMITED" &&
            err.isRateLimited === true &&
            err.retryAfterMs === 90_000
        );
      }
    );
  });
});
