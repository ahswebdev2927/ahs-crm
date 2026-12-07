import crypto from "crypto";

export type MockMetaEndpointBehavior =
  | { kind: "json"; status?: number; body: unknown }
  | { kind: "raw"; status: number; text: string }
  | { kind: "network_error"; message?: string };

export interface RecordedMetaGraphRequest {
  url: string;
  pathname: string;
  method: string;
  hasAccessToken: boolean;
  hasAppSecretProof: boolean;
  appSecretProofValid: boolean;
}

/**
 * Isolated test-only HTTP mock for Meta Graph API Lead Retrieval endpoints.
 * Intercepts globalThis.fetch without modifying production code or adding dependencies.
 */
export class MockMetaGraphApiAdapter {
  private readonly originalFetch: typeof fetch;
  private readonly routes = new Map<string, MockMetaEndpointBehavior[]>();
  private defaultBehavior: MockMetaEndpointBehavior = {
    kind: "json",
    status: 404,
    body: { error: { message: "Mock route not configured", code: 100 } },
  };
  public readonly requests: RecordedMetaGraphRequest[] = [];

  constructor(private readonly expectedAppSecret: string) {
    this.originalFetch = globalThis.fetch;
  }

  public install(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsedUrl = new URL(urlStr);
      const accessToken = parsedUrl.searchParams.get("access_token");
      const appSecretProof = parsedUrl.searchParams.get("appsecret_proof");

      const expectedProof = accessToken
        ? crypto
            .createHmac("sha256", this.expectedAppSecret)
            .update(accessToken, "utf8")
            .digest("hex")
        : null;

      this.requests.push({
        url: urlStr,
        pathname: parsedUrl.pathname,
        method: init?.method ?? "GET",
        hasAccessToken: Boolean(accessToken),
        hasAppSecretProof: Boolean(appSecretProof),
        appSecretProofValid: Boolean(
          accessToken && appSecretProof && expectedProof === appSecretProof
        ),
      });

      const queue = this.routes.get(parsedUrl.pathname);
      const behavior =
        queue && queue.length > 0
          ? queue.length > 1
            ? queue.shift()!
            : queue[0]
          : this.defaultBehavior;

      if (behavior.kind === "network_error") {
        throw new Error(behavior.message ?? "Simulated network timeout");
      }

      if (behavior.kind === "raw") {
        return new Response(behavior.text, {
          status: behavior.status,
          headers: { "Content-Type": "text/plain" },
        });
      }

      return new Response(JSON.stringify(behavior.body), {
        status: behavior.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  }

  public restore(): void {
    globalThis.fetch = this.originalFetch;
  }

  public reset(): void {
    this.routes.clear();
    this.requests.length = 0;
  }

  /**
   * Registers one or more sequential responses for a Graph API path (e.g. `/v27.0/leadgen_1`).
   * The last item in the sequence repeats if called again.
   */
  public mockPath(pathname: string, ...behaviors: MockMetaEndpointBehavior[]): void {
    this.routes.set(pathname, [...behaviors]);
  }
}
