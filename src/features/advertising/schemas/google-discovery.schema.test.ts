import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatGoogleCustomerId,
  googleAccountMetadataSchema,
  googleCustomerClientSearchRowSchema,
  googleCustomerIdSchema,
  googleCustomerProbeRowSchema,
  normalizeGoogleCustomerId,
  saveGoogleAccountsSelectionSchema,
} from "./google-discovery.schema";
import { googleConnectionMetadataSchema, googleEnvSchema } from "./google-oauth.schema";

describe("Phase 3.3 — Google Discovery Schemas & Backward Compatibility", () => {
  it("normalizes and formats 10-digit Google Ads customer IDs", () => {
    assert.equal(normalizeGoogleCustomerId("123-456-7890"), "1234567890");
    assert.equal(normalizeGoogleCustomerId("customers/1234567890"), "1234567890");
    assert.equal(normalizeGoogleCustomerId(" customers/987-654-3210 "), "9876543210");
    assert.equal(normalizeGoogleCustomerId("12345"), null);
    assert.equal(normalizeGoogleCustomerId("customers/abc1234567"), null);
    assert.equal(formatGoogleCustomerId("1234567890"), "123-456-7890");

    assert.equal(googleCustomerIdSchema.parse("customers/555-666-7777"), "5556667777");
    assert.throws(() => googleCustomerIdSchema.parse("not-an-id"));
  });

  it("parses both camelCase and snake_case customer_client GAQL rows with safe fallbacks", () => {
    const camel = googleCustomerClientSearchRowSchema.parse({
      customerClient: {
        clientCustomer: "customers/1112223334",
        id: "1112223334",
        descriptiveName: "AHS Search Account",
        currencyCode: "inr",
        timeZone: "Asia/Kolkata",
        level: "1",
        manager: false,
        status: "enabled",
        testAccount: true,
      },
    });
    assert.equal(camel.id, "1112223334");
    assert.equal(camel.descriptiveName, "AHS Search Account");
    assert.equal(camel.currencyCode, "INR");
    assert.equal(camel.level, 1);
    assert.equal(camel.manager, false);
    assert.equal(camel.status, "ENABLED");
    assert.equal(camel.testAccount, true);

    const snake = googleCustomerClientSearchRowSchema.parse({
      customer_client: {
        client_customer: "customers/2223334445",
        level: 2,
        manager: true,
        status: "SUSPENDED",
      },
    });
    assert.equal(snake.id, "2223334445");
    assert.equal(snake.descriptiveName, "Google Ads (222-333-4445)");
    assert.equal(snake.currencyCode, "INR");
    assert.equal(snake.timeZone, "Asia/Kolkata");
    assert.equal(snake.manager, true);
    assert.equal(snake.status, "SUSPENDED");
  });

  it("parses customer probe rows and save selection payloads", () => {
    const probe = googleCustomerProbeRowSchema.parse({
      customer: {
        id: "3334445556",
        descriptiveName: "AHS Lead Gen",
        currencyCode: "INR",
        timeZone: "Asia/Kolkata",
        status: "ENABLED",
        manager: false,
        testAccount: false,
      },
    });
    assert.equal(probe.id, "3334445556");
    assert.equal(probe.status, "ENABLED");

    const selection = saveGoogleAccountsSelectionSchema.parse({
      selectedAccountIds: ["111-222-3334", "customers/4445556667"],
      expectedRevision: 1700000000000,
    });
    assert.deepEqual(selection.selectedAccountIds, ["1112223334", "4445556667"]);

    assert.throws(() =>
      saveGoogleAccountsSelectionSchema.parse({
        selectedAccountIds: ["invalid"],
        expectedRevision: 10,
      })
    );
  });

  it("preserves backward compatibility for Phase 3.2 connection metadata and optional API version", () => {
    const envParsed = googleEnvSchema.parse({
      APP_ENV: "development",
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      GOOGLE_REDIRECT_URI: "http://localhost:3000/api/integrations/google/callback",
      GOOGLE_ADS_MCC_CUSTOMER_ID: "123-456-7890",
      GOOGLE_ADS_API_VERSION: "",
      GOOGLE_TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    });
    assert.equal(envParsed.GOOGLE_ADS_API_VERSION, "v26");

    const phase32Meta = googleConnectionMetadataSchema.parse({
      ownershipType: "ahs",
      mccCustomerId: "1234567890",
      googleUserEmail: "ads@ahs.example",
      googleUserSubject: "sub-1",
      grantedScopes: ["https://www.googleapis.com/auth/adwords"],
      tokenType: "offline_oauth2",
      hasRefreshToken: true,
      lastTokenRefreshAt: 1000,
      lastHealthCheckAt: 1000,
    });
    assert.equal(phase32Meta.mccDescriptiveName, null);
    assert.equal(phase32Meta.mccVerifiedAt, null);

    const accountMeta = googleAccountMetadataSchema.parse({
      resourceName: "customers/1112223334",
      mccCustomerId: "1234567890",
      level: 1,
      manager: false,
      accountStatus: "ENABLED",
      testAccount: true,
      directAccessible: true,
      accessibleViaMcc: true,
      lastVerifiedAt: 1700000000000,
      accessibilityError: null,
    });
    assert.equal(accountMeta.accountStatus, "ENABLED");
  });
});
