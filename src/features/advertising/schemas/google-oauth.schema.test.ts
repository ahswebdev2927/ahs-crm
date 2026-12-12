import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  googleConnectionMetadataSchema,
  googleEnvSchema,
  googleHealthQuerySchema,
  googleOAuthCallbackQuerySchema,
  googleOAuthStatePayloadSchema,
  googleTokenExchangeResponseSchema,
  googleTokenInfoResponseSchema,
} from "./google-oauth.schema";

const VALID_BASE_ENV = {
  APP_ENV: "development" as const,
  GOOGLE_CLIENT_ID: "123456-abc.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "GOCSPX-test-secret-value",
  GOOGLE_REDIRECT_URI: "http://localhost:3000/api/integrations/google/callback",
  GOOGLE_ADS_MCC_CUSTOMER_ID: "123-456-7890",
  GOOGLE_TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

describe("Google OAuth Constants & Zod Schemas", () => {
  it("normalizes hyphens in GOOGLE_ADS_MCC_CUSTOMER_ID and allows optional developer token", () => {
    const parsed = googleEnvSchema.parse({
      ...VALID_BASE_ENV,
      GOOGLE_ADS_DEVELOPER_TOKEN: "   ",
    });

    assert.equal(parsed.GOOGLE_ADS_MCC_CUSTOMER_ID, "1234567890");
    assert.equal(parsed.GOOGLE_ADS_DEVELOPER_TOKEN, undefined);
  });

  it("rejects invalid MCC IDs, short encryption keys, and non-HTTPS production redirect URIs", () => {
    assert.throws(() =>
      googleEnvSchema.parse({
        ...VALID_BASE_ENV,
        GOOGLE_ADS_MCC_CUSTOMER_ID: "12345",
      })
    );

    assert.throws(() =>
      googleEnvSchema.parse({
        ...VALID_BASE_ENV,
        GOOGLE_TOKEN_ENCRYPTION_KEY: "too-short",
      })
    );

    assert.throws(() =>
      googleEnvSchema.parse({
        ...VALID_BASE_ENV,
        APP_ENV: "production",
        GOOGLE_REDIRECT_URI: "http://crm.example.com/api/integrations/google/callback",
      })
    );

    const prodValid = googleEnvSchema.parse({
      ...VALID_BASE_ENV,
      APP_ENV: "production",
      GOOGLE_REDIRECT_URI: "https://crm.example.com/api/integrations/google/callback",
    });
    assert.equal(prodValid.APP_ENV, "production");
  });

  it("enforces ownership invariants on OAuth state payloads and health queries", () => {
    const validNonce = "a".repeat(64);
    assert.equal(
      googleOAuthStatePayloadSchema.parse({
        state: validNonce,
        userId: "user-1",
        ownershipType: "ahs",
        customerId: null,
        expiresAt: Date.now() + 60_000,
      }).ownershipType,
      "ahs"
    );

    assert.throws(() =>
      googleOAuthStatePayloadSchema.parse({
        state: validNonce,
        userId: "user-1",
        ownershipType: "ahs",
        customerId: "cust-1",
        expiresAt: Date.now() + 60_000,
      })
    );

    assert.throws(() =>
      googleOAuthStatePayloadSchema.parse({
        state: validNonce,
        userId: "user-1",
        ownershipType: "client",
        customerId: null,
        expiresAt: Date.now() + 60_000,
      })
    );

    assert.deepEqual(googleHealthQuerySchema.parse({}), {
      ownershipType: "ahs",
    });

    assert.throws(() =>
      googleHealthQuerySchema.parse({ ownershipType: "ahs", customerId: "cust-1" })
    );
    assert.throws(() =>
      googleHealthQuerySchema.parse({ ownershipType: "client" })
    );
  });

  it("normalizes empty callback query parameters and validates token payloads", () => {
    const query = googleOAuthCallbackQuerySchema.parse({
      code: "  ",
      state: "abc",
      error: "",
    });
    assert.equal(query.code, undefined);
    assert.equal(query.state, "abc");
    assert.equal(query.error, undefined);

    const tokenRes = googleTokenExchangeResponseSchema.parse({
      access_token: "ya29.test",
      expires_in: "3599",
      token_type: "Bearer",
      refresh_token: "1//0g_refresh",
      scope: "https://www.googleapis.com/auth/adwords openid email",
    });
    assert.equal(tokenRes.expires_in, 3599);

    const tokenInfo = googleTokenInfoResponseSchema.parse({
      aud: VALID_BASE_ENV.GOOGLE_CLIENT_ID,
      sub: "100200300",
      scope: "https://www.googleapis.com/auth/adwords",
      expires_in: "3598",
      email: "ads@ahs.example",
      email_verified: "true",
    });
    assert.equal(tokenInfo.expires_in, 3598);

    const metadata = googleConnectionMetadataSchema.parse({
      ownershipType: "ahs",
      mccCustomerId: "1234567890",
      googleUserEmail: "ads@ahs.example",
      googleUserSubject: "100200300",
      grantedScopes: ["https://www.googleapis.com/auth/adwords"],
      tokenType: "offline_oauth2",
      hasRefreshToken: true,
      lastTokenRefreshAt: null,
      lastHealthCheckAt: null,
    });
    assert.equal(metadata.mccCustomerId, "1234567890");
  });
});
