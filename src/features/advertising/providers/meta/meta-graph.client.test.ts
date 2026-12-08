import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { fetchMetaGraphJson, fetchMetaGraphPaginated, MetaGraphError } from "./meta-graph.client";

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

  it("returns nextCursor on truncated pagination and resumes from afterCursor", async () => {
    const requestedUrls: string[] = [];
    await withMockedFetch(
      async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes("after=CURSOR_PAGE_2")) {
          return new Response(
            JSON.stringify({ data: [{ id: "lead_2" }], paging: {} }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            data: [{ id: "lead_1" }],
            paging: {
              cursors: { after: "CURSOR_PAGE_2" },
              next: "https://graph.facebook.com/v27.0/form/leads?after=CURSOR_PAGE_2",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
      async () => {
        const first = await fetchMetaGraphPaginated(
          {
            graphApiVersion: "v27.0",
            path: "/123/leads",
            accessToken: "tok",
            appSecret: "sec",
            operation: "test paginated",
            maxPages: 1,
          },
          dummySchema
        );
        assert.equal(first.truncated, true);
        assert.equal(first.nextCursor, "CURSOR_PAGE_2");

        const resumed = await fetchMetaGraphPaginated(
          {
            graphApiVersion: "v27.0",
            path: "/123/leads",
            accessToken: "tok",
            appSecret: "sec",
            operation: "test paginated resume",
            maxPages: 1,
            afterCursor: first.nextCursor!,
          },
          dummySchema
        );
        assert.equal(resumed.truncated, false);
        assert.equal(resumed.nextCursor, null);
        assert.equal(resumed.items[0]?.id, "lead_2");
        assert.ok(requestedUrls[1]?.includes("after=CURSOR_PAGE_2"));
      }
    );
  });

  it("classifies invalid/expired cursor (400 code 100 cursor message) as META_PAGINATION_CURSOR_INVALID without misclassifying other 400 errors", async () => {
    await withMockedFetch(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 100, message: "Invalid parameter: after cursor has expired" },
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        ),
      async () => {
        await assert.rejects(
          () =>
            fetchMetaGraphJson("https://graph.facebook.com/v27.0/123/leads?after=bad", dummySchema, {
              allowRetry: false,
              operation: "test cursor invalid",
            }),
          (err: unknown) =>
            err instanceof MetaGraphError && err.errorCode === "META_PAGINATION_CURSOR_INVALID"
        );
      }
    );

    await withMockedFetch(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 100, message: "Unsupported get request. Object does not exist." },
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        ),
      async () => {
        await assert.rejects(
          () =>
            fetchMetaGraphJson("https://graph.facebook.com/v27.0/123/leads", dummySchema, {
              allowRetry: false,
              operation: "test generic 400",
            }),
          (err: unknown) =>
            err instanceof MetaGraphError && err.errorCode === "META_GRAPH_API_ERROR"
        );
      }
    );
  });
});
