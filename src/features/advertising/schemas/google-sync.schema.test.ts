import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  convertMicrosToPaiseIfInr,
  deriveGoogleAdName,
  extractGoogleNumericId,
  googleAdGroupAdSearchRowSchema,
  googleAdGroupSearchRowSchema,
  googleCampaignLeadFormLinkRowSchema,
  googleCampaignSearchRowSchema,
  googleCustomerLeadFormLinkRowSchema,
  googleLeadFormAssetSearchRowSchema,
  parseGoogleDateTime,
} from "./google-sync.schema";

describe("Google Ads Sync Schemas & Normalization Helpers", () => {
  it("extracts numeric resource IDs and parses Google timestamps deterministically", () => {
    assert.equal(extractGoogleNumericId("123456789"), "123456789");
    assert.equal(extractGoogleNumericId(987654321), "987654321");
    assert.equal(extractGoogleNumericId("customers/1112223334/campaigns/555666777"), "555666777");
    assert.equal(extractGoogleNumericId("customers/1112223334/assets/888999"), "888999");
    assert.equal(extractGoogleNumericId(""), null);
    assert.equal(extractGoogleNumericId("customers/111/campaigns/abc"), null);

    assert.equal(parseGoogleDateTime("2026-12-01")?.toISOString(), "2026-12-01T00:00:00.000Z");
    assert.equal(
      parseGoogleDateTime("2026-12-01 09:30:15")?.toISOString(),
      "2026-12-01T09:30:15.000Z"
    );
    assert.equal(parseGoogleDateTime("not-a-date"), null);
  });

  it("converts micros to paise only for INR child accounts", () => {
    assert.equal(convertMicrosToPaiseIfInr(500_000_000, "INR"), 50_000); // ₹500.00 -> 50,000 paise
    assert.equal(convertMicrosToPaiseIfInr(1_250_000, "inr"), 125); // ₹1.25 -> 125 paise
    assert.equal(convertMicrosToPaiseIfInr(500_000_000, "USD"), null);
    assert.equal(convertMicrosToPaiseIfInr(null, "INR"), null);
    assert.equal(convertMicrosToPaiseIfInr(-100, "INR"), null);
  });

  it("derives deterministic display names when ad.name is omitted", () => {
    assert.equal(
      deriveGoogleAdName({
        explicitName: "  Solar Rooftop RSA  ",
        adType: "RESPONSIVE_SEARCH_AD",
        headlines: ["Save on Electricity"],
        adId: "42",
      }),
      "Solar Rooftop RSA"
    );
    assert.equal(
      deriveGoogleAdName({
        explicitName: "   ",
        adType: "RESPONSIVE_SEARCH_AD",
        headlines: ["", "AHS Commercial HVAC"],
        adId: "42",
      }),
      "AHS Commercial HVAC"
    );
    assert.equal(
      deriveGoogleAdName({
        explicitName: null,
        adType: "RESPONSIVE_SEARCH_AD",
        headlines: [],
        adId: "42",
      }),
      "Responsive Search Ad #42"
    );
    assert.equal(
      deriveGoogleAdName({
        explicitName: null,
        adType: "UNKNOWN",
        headlines: [],
        adId: "42",
      }),
      "Google Ad #42"
    );
  });

  it("parses camelCase and snake_case campaign GAQL rows with budget micros", () => {
    const camel = googleCampaignSearchRowSchema.parse({
      campaign: {
        id: "1001",
        resourceName: "customers/1234567890/campaigns/1001",
        name: "AHS Search Leads",
        status: "enabled",
        primaryStatus: "eligible",
        advertisingChannelType: "search",
        startDateTime: "2026-11-01 00:00:00",
        endDateTime: "2026-12-31 23:59:59",
      },
      campaignBudget: {
        id: "2001",
        resourceName: "customers/1234567890/campaignBudgets/2001",
        amountMicros: "1500000000",
        period: "DAILY",
      },
    });

    assert.equal(camel.id, "1001");
    assert.equal(camel.status, "ENABLED");
    assert.equal(camel.primaryStatus, "ELIGIBLE");
    assert.equal(camel.advertisingChannelType, "SEARCH");
    assert.equal(camel.amountMicros, 1_500_000_000);
    assert.equal(camel.budgetPeriod, "DAILY");
    assert.equal(camel.startTime?.toISOString(), "2026-11-01T00:00:00.000Z");

    const snake = googleCampaignSearchRowSchema.parse({
      campaign: {
        resource_name: "customers/1234567890/campaigns/1002",
        name: "PMax Campaign",
        status: "PAUSED",
        advertising_channel_type: "PERFORMANCE_MAX",
      },
      campaign_budget: {
        resource_name: "customers/1234567890/campaignBudgets/2002",
        total_amount_micros: 2500000000,
        period: "CUSTOM_PERIOD",
      },
    });

    assert.equal(snake.id, "1002");
    assert.equal(snake.budgetId, "2002");
    assert.equal(snake.amountMicros, null);
    assert.equal(snake.totalAmountMicros, 2_500_000_000);
  });

  it("parses ad_group and ad_group_ad rows across camelCase and snake_case", () => {
    const adGroup = googleAdGroupSearchRowSchema.parse({
      ad_group: {
        id: "3001",
        resource_name: "customers/1234567890/adGroups/3001",
        name: "Commercial AC Installation",
        status: "ENABLED",
        type: "SEARCH_STANDARD",
      },
      campaign: {
        id: "1001",
        resource_name: "customers/1234567890/campaigns/1001",
      },
    });
    assert.equal(adGroup.id, "3001");
    assert.equal(adGroup.campaignId, "1001");
    assert.equal(adGroup.type, "SEARCH_STANDARD");

    const ad = googleAdGroupAdSearchRowSchema.parse({
      adGroupAd: {
        resourceName: "customers/1234567890/adGroupAds/3001~4001",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        ad: {
          id: "4001",
          resourceName: "customers/1234567890/ads/4001",
          type: "RESPONSIVE_SEARCH_AD",
          finalUrls: ["https://ahs.example/solar"],
          responsiveSearchAd: {
            headlines: [{ text: "Industrial Solar Solutions" }],
          },
        },
      },
      adGroup: {
        id: "3001",
        resourceName: "customers/1234567890/adGroups/3001",
      },
      campaign: {
        id: "1001",
      },
    });
    assert.equal(ad.id, "4001");
    assert.equal(ad.adGroupId, "3001");
    assert.equal(ad.explicitName, null);
    assert.equal(ad.name, "Industrial Solar Solutions");
    assert.deepEqual(ad.finalUrls, ["https://ahs.example/solar"]);
  });

  it("parses lead form assets while stripping webhook secret fields and parses asset links", () => {
    const asset = googleLeadFormAssetSearchRowSchema.parse({
      asset: {
        id: "5001",
        resource_name: "customers/1234567890/assets/5001",
        name: "Commercial Inquiry Form",
        type: "LEAD_FORM",
        lead_form_asset: {
          business_name: "AHS Engineering",
          headline: "Request a Site Survey",
          description: "Get a custom quote within 24 hours.",
          call_to_action_type: "GET_QUOTE",
          fields: [{ input_type: "FULL_NAME" }, { input_type: "PHONE_NUMBER" }],
          custom_question_fields: [{ custom_question_text: "Building area in sq ft?" }],
          delivery_methods: [
            {
              webhook: {
                advertiser_webhook_url: "https://crm.ahs.example/api/webhooks/google?token=abc",
                google_secret: "SUPER_SECRET_KEY_VALUE",
                payload_schema_version: 1,
              },
            },
          ],
        },
      },
    });

    assert.equal(asset.id, "5001");
    assert.equal(asset.name, "Commercial Inquiry Form");
    assert.equal(asset.fields.length, 2);
    assert.equal(asset.customQuestions[0].questionText, "Building area in sq ft?");
    assert.deepEqual(asset.deliveryMethods, [
      { type: "WEBHOOK", hasWebhook: true, webhookHost: "crm.ahs.example" },
    ]);
    assert.equal(JSON.stringify(asset).includes("SUPER_SECRET_KEY_VALUE"), false);

    const campLink = googleCampaignLeadFormLinkRowSchema.parse({
      campaign_asset: {
        resource_name: "customers/1234567890/campaignAssets/1001~5001~LEAD_FORM",
        campaign: "customers/1234567890/campaigns/1001",
        asset: "customers/1234567890/assets/5001",
        status: "ENABLED",
      },
    });
    assert.equal(campLink.campaignId, "1001");
    assert.equal(campLink.assetId, "5001");

    const custLink = googleCustomerLeadFormLinkRowSchema.parse({
      customerAsset: {
        resourceName: "customers/1234567890/customerAssets/5001~LEAD_FORM",
        asset: "customers/1234567890/assets/5001",
        status: "ENABLED",
      },
    });
    assert.equal(custLink.assetId, "5001");
  });

  it("rejects malformed GAQL rows missing required identifiers", () => {
    assert.throws(() => googleCampaignSearchRowSchema.parse({ campaign: { name: "No ID" } }));
    assert.throws(() =>
      googleAdGroupSearchRowSchema.parse({ adGroup: { id: "10" }, campaign: {} })
    );
    assert.throws(() =>
      googleAdGroupAdSearchRowSchema.parse({ adGroupAd: { ad: { name: "Missing IDs" } } })
    );
    assert.throws(() => googleLeadFormAssetSearchRowSchema.parse({ asset: { name: "No ID" } }));
  });
});