import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSafeRelativeRedirect } from "./response";
import { sanitizeUrlForLog } from "./withErrorHandling";

describe("Safe Relative Redirect & URL Log Sanitization", () => {
  it("creates a 307 relative Location header without host or protocol", () => {
    const res = createSafeRelativeRedirect("/advertising/integrations?meta=connected");
    assert.equal(res.status, 307);
    assert.equal(res.headers.get("location"), "/advertising/integrations?meta=connected");
  });

  it("rejects absolute, protocol-relative, backslash, and CRLF redirect paths", () => {
    for (const badPath of [
      "https://evil.com/phish",
      "http://localhost:3000/advertising/integrations",
      "//evil.com/phish",
      "/\\evil.com",
      "advertising/integrations",
      "/advertising/integrations\r\nSet-Cookie: evil=1",
      "",
    ]) {
      assert.throws(() => createSafeRelativeRedirect(badPath), /Invalid internal redirect/i);
    }
  });

  it("redacts sensitive OAuth and credential query parameters while preserving safe params", () => {
    const raw =
      "https://snipping-unhidden-basin.ngrok-free.dev/api/integrations/meta/callback?code=AQBxSecretCode&state=deadbeef1234&meta=connected&ACCESS_TOKEN=tok123&client_secret=sec999";
    const sanitized = sanitizeUrlForLog(raw);

    assert.ok(!sanitized.includes("AQBxSecretCode"));
    assert.ok(!sanitized.includes("deadbeef1234"));
    assert.ok(!sanitized.includes("tok123"));
    assert.ok(!sanitized.includes("sec999"));
    assert.ok(sanitized.includes("code=REDACTED"));
    assert.ok(sanitized.includes("state=REDACTED"));
    assert.ok(sanitized.includes("ACCESS_TOKEN=REDACTED"));
    assert.ok(sanitized.includes("client_secret=REDACTED"));
    assert.ok(sanitized.includes("meta=connected"));
  });

  it("redacts relative URLs and malformed query strings safely", () => {
    const rel = sanitizeUrlForLog("/api/webhooks/meta?hub.verify_token=my_verify&hub.challenge=123");
    assert.equal(rel, "/api/webhooks/meta?hub.verify_token=REDACTED&hub.challenge=123");
  });
});
