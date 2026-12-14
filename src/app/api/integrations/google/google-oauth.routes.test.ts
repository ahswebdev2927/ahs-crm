import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as connectGet } from "@/app/api/integrations/google/connect/route";
import { GET as callbackGet } from "@/app/api/integrations/google/callback/route";
import { POST as disconnectPost } from "@/app/api/integrations/google/disconnect/route";
import { GET as healthGet } from "@/app/api/integrations/google/health/route";
import { POST as refreshPost } from "@/app/api/integrations/google/refresh/route";
import { proxy } from "@/proxy";

describe("Phase 3.2 — Google OAuth API Routes & Security", () => {
  it("rejects unauthenticated requests to all Google OAuth endpoints with 401", async () => {
    const connectReq = new NextRequest("http://localhost:3000/api/integrations/google/connect");
    const connectRes = await connectGet(connectReq, { params: Promise.resolve({}) });
    assert.equal(connectRes.status, 401);

    const callbackReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/callback?code=abc&state=def"
    );
    const callbackRes = await callbackGet(callbackReq, { params: Promise.resolve({}) });
    assert.equal(callbackRes.status, 401);

    const disconnectReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/disconnect",
      { method: "POST" }
    );
    const disconnectRes = await disconnectPost(disconnectReq, {
      params: Promise.resolve({}),
    });
    assert.equal(disconnectRes.status, 401);

    const healthReq = new NextRequest("http://localhost:3000/api/integrations/google/health");
    const healthRes = await healthGet(healthReq, { params: Promise.resolve({}) });
    assert.equal(healthRes.status, 401);

    const refreshReq = new NextRequest(
      "http://localhost:3000/api/integrations/google/refresh",
      { method: "POST" }
    );
    const refreshRes = await refreshPost(refreshReq, { params: Promise.resolve({}) });
    assert.equal(refreshRes.status, 401);
  });

  it("blocks cross-origin CSRF POST attempts to Google disconnect and refresh in proxy", async () => {
    for (const path of [
      "/api/integrations/google/disconnect",
      "/api/integrations/google/refresh",
    ]) {
      const req = new NextRequest(`http://localhost:3000${path}`, {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "https://evil.example",
          cookie: "session_token=fake.jwt.token",
        },
      });
      const res = await proxy(req);
      assert.equal(res.status, 403);
    }
  });
});
