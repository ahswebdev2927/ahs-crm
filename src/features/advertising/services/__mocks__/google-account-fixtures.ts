/**
 * Synthetic Google Ads MCC, Child Account, Campaign, Ad Group, Ad, and Lead Form fixtures.
 * All monetary budgets are in INR micros (1 INR = 1,000,000 micros = 100 paise).
 */

export const MOCK_GOOGLE_MCC_ACCOUNT = {
  id: "1002003000",
  resourceName: "customers/1002003000",
  descriptiveName: "AHS Home Services MCC",
  currencyCode: "INR",
  timeZone: "Asia/Kolkata",
  level: 0,
  manager: true,
  status: "ENABLED" as const,
  testAccount: true,
};

export const MOCK_GOOGLE_CHILD_ACCOUNTS = [
  {
    id: "2003004001",
    resourceName: "customers/1002003000/customerClients/2003004001",
    clientCustomer: "customers/2003004001",
    descriptiveName: "AHS Bangalore Search & Lead Forms",
    currencyCode: "INR",
    timeZone: "Asia/Kolkata",
    level: 1,
    manager: false,
    status: "ENABLED" as const,
    testAccount: true,
    accessible: true,
  },
  {
    id: "2003004002",
    resourceName: "customers/1002003000/customerClients/2003004002",
    clientCustomer: "customers/2003004002",
    descriptiveName: "AHS Hyderabad Performance Max",
    currencyCode: "INR",
    timeZone: "Asia/Kolkata",
    level: 1,
    manager: false,
    status: "ENABLED" as const,
    testAccount: true,
    accessible: true,
  },
  {
    id: "2003004003",
    resourceName: "customers/1002003000/customerClients/2003004003",
    clientCustomer: "customers/2003004003",
    descriptiveName: "AHS Suspended Legacy Account",
    currencyCode: "INR",
    timeZone: "Asia/Kolkata",
    level: 1,
    manager: false,
    status: "SUSPENDED" as const,
    testAccount: true,
    accessible: false,
  },
];

export const MOCK_GOOGLE_CAMPAIGNS_BY_CUSTOMER: Record<
  string,
  Array<{
    campaign: {
      id: string;
      resourceName: string;
      name: string;
      status: string;
      primaryStatus: string;
      advertisingChannelType: string;
      advertisingChannelSubType?: string;
      startDateTime: string;
      endDateTime: string;
    };
    campaignBudget: {
      id: string;
      resourceName: string;
      amountMicros: string;
      totalAmountMicros?: string;
      period: string;
    };
  }>
> = {
  "2003004001": [
    {
      campaign: {
        id: "3001001",
        resourceName: "customers/2003004001/campaigns/3001001",
        name: "Google Search: Bangalore Deep Cleaning",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        advertisingChannelType: "SEARCH",
        startDateTime: "2026-01-01 00:00:00",
        endDateTime: "2027-12-31 23:59:59",
      },
      campaignBudget: {
        id: "4001001",
        resourceName: "customers/2003004001/campaignBudgets/4001001",
        amountMicros: "2500000000", // ₹2,500.00 daily
        period: "DAILY",
      },
    },
    {
      campaign: {
        id: "3001002",
        resourceName: "customers/2003004001/campaigns/3001002",
        name: "Google Search: Bangalore Pest Control",
        status: "PAUSED",
        primaryStatus: "PAUSED",
        advertisingChannelType: "SEARCH",
        startDateTime: "2026-02-01 00:00:00",
        endDateTime: "2027-12-31 23:59:59",
      },
      campaignBudget: {
        id: "4001002",
        resourceName: "customers/2003004001/campaignBudgets/4001002",
        amountMicros: "1500000000", // ₹1,500.00 daily
        period: "DAILY",
      },
    },
  ],
  "2003004002": [
    {
      campaign: {
        id: "3002001",
        resourceName: "customers/2003004002/campaigns/3002001",
        name: "Google PMax: Hyderabad Home Painting",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        advertisingChannelType: "PERFORMANCE_MAX",
        startDateTime: "2026-03-01 00:00:00",
        endDateTime: "2027-12-31 23:59:59",
      },
      campaignBudget: {
        id: "4002001",
        resourceName: "customers/2003004002/campaignBudgets/4002001",
        amountMicros: "3500000000", // ₹3,500.00 daily
        period: "DAILY",
      },
    },
  ],
};

export const MOCK_GOOGLE_AD_GROUPS_BY_CUSTOMER: Record<
  string,
  Array<{
    adGroup: {
      id: string;
      resourceName: string;
      name: string;
      status: string;
      primaryStatus: string;
      type: string;
    };
    campaign: {
      id: string;
      resourceName: string;
    };
  }>
> = {
  "2003004001": [
    {
      adGroup: {
        id: "5001001",
        resourceName: "customers/2003004001/adGroups/5001001",
        name: "Deep Cleaning — Whitefield & Indiranagar",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        type: "SEARCH_STANDARD",
      },
      campaign: {
        id: "3001001",
        resourceName: "customers/2003004001/campaigns/3001001",
      },
    },
    {
      adGroup: {
        id: "5001002",
        resourceName: "customers/2003004001/adGroups/5001002",
        name: "Termite & Cockroach Control — Bangalore",
        status: "PAUSED",
        primaryStatus: "PAUSED",
        type: "SEARCH_STANDARD",
      },
      campaign: {
        id: "3001002",
        resourceName: "customers/2003004001/campaigns/3001002",
      },
    },
  ],
  "2003004002": [
    {
      adGroup: {
        id: "5002001",
        resourceName: "customers/2003004002/adGroups/5002001",
        name: "Interior Painting — Jubilee Hills",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        type: "SEARCH_STANDARD",
      },
      campaign: {
        id: "3002001",
        resourceName: "customers/2003004002/campaigns/3002001",
      },
    },
  ],
};

export const MOCK_GOOGLE_ADS_BY_CUSTOMER: Record<
  string,
  Array<{
    adGroupAd: {
      resourceName: string;
      status: string;
      primaryStatus: string;
      ad: {
        id: string;
        resourceName: string;
        name?: string;
        type: string;
        finalUrls: string[];
        responsiveSearchAd?: {
          headlines: Array<{ text: string }>;
        };
      };
    };
    adGroup: {
      id: string;
      resourceName: string;
    };
    campaign: {
      id: string;
    };
  }>
> = {
  "2003004001": [
    {
      adGroupAd: {
        resourceName: "customers/2003004001/adGroupAds/5001001~6001001",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        ad: {
          id: "6001001",
          resourceName: "customers/2003004001/ads/6001001",
          type: "RESPONSIVE_SEARCH_AD",
          finalUrls: ["https://ahs.example.com/bangalore-deep-cleaning"],
          responsiveSearchAd: {
            headlines: [{ text: "AHS Home Deep Cleaning Bangalore" }],
          },
        },
      },
      adGroup: {
        id: "5001001",
        resourceName: "customers/2003004001/adGroups/5001001",
      },
      campaign: {
        id: "3001001",
      },
    },
  ],
  "2003004002": [
    {
      adGroupAd: {
        resourceName: "customers/2003004002/adGroupAds/5002001~6002001",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
        ad: {
          id: "6002001",
          resourceName: "customers/2003004002/ads/6002001",
          name: "Hyderabad Express Home Painting",
          type: "RESPONSIVE_SEARCH_AD",
          finalUrls: ["https://ahs.example.com/hyderabad-painting"],
        },
      },
      adGroup: {
        id: "5002001",
        resourceName: "customers/2003004002/adGroups/5002001",
      },
      campaign: {
        id: "3002001",
      },
    },
  ],
};

export const MOCK_GOOGLE_LEAD_FORM_ASSETS_BY_CUSTOMER: Record<
  string,
  Array<{
    asset: {
      id: string;
      resourceName: string;
      name: string;
      type: "LEAD_FORM";
      leadFormAsset: {
        businessName: string;
        headline: string;
        description: string;
        callToActionType: string;
        callToActionDescription: string;
        privacyPolicyUrl: string;
        postSubmitHeadline: string;
        postSubmitDescription: string;
        fields: Array<{ inputType: string }>;
        customQuestionFields: Array<{ customQuestionText: string }>;
        deliveryMethods: Array<{ webhook?: { advertiserWebhookUrl: string } }>;
      };
    };
  }>
> = {
  "2003004001": [
    {
      asset: {
        id: "7001001",
        resourceName: "customers/2003004001/assets/7001001",
        name: "AHS Bangalore Deep Cleaning Lead Form",
        type: "LEAD_FORM",
        leadFormAsset: {
          businessName: "AHS Home Services",
          headline: "Book Professional Deep Cleaning",
          description: "Get a callback within 15 minutes with transparent INR pricing.",
          callToActionType: "GET_QUOTE",
          callToActionDescription: "Request Free Quote",
          privacyPolicyUrl: "https://ahs.example.com/privacy",
          postSubmitHeadline: "Thank you!",
          postSubmitDescription: "Our Bangalore team will reach out shortly.",
          fields: [
            { inputType: "FULL_NAME" },
            { inputType: "PHONE_NUMBER" },
            { inputType: "EMAIL" },
            { inputType: "CITY" },
          ],
          customQuestionFields: [
            { customQuestionText: "Property size (BHK)?" },
          ],
          deliveryMethods: [
            { webhook: { advertiserWebhookUrl: "https://crm.ahs.example.com/api/webhooks/google" } },
          ],
        },
      },
    },
  ],
  "2003004002": [
    {
      asset: {
        id: "7002001",
        resourceName: "customers/2003004002/assets/7002001",
        name: "AHS Hyderabad Painting Lead Form",
        type: "LEAD_FORM",
        leadFormAsset: {
          businessName: "AHS Home Services",
          headline: "Free Home Painting Inspection",
          description: "Book a site visit in Hyderabad.",
          callToActionType: "BOOK_NOW",
          callToActionDescription: "Book Inspection",
          privacyPolicyUrl: "https://ahs.example.com/privacy",
          postSubmitHeadline: "Request Received",
          postSubmitDescription: "We will call you shortly.",
          fields: [
            { inputType: "FULL_NAME" },
            { inputType: "PHONE_NUMBER" },
            { inputType: "CITY" },
          ],
          customQuestionFields: [
            { customQuestionText: "Interior or Exterior painting?" },
          ],
          deliveryMethods: [],
        },
      },
    },
  ],
};

export const MOCK_GOOGLE_CAMPAIGN_LEAD_FORM_LINKS_BY_CUSTOMER: Record<
  string,
  Array<{
    campaignAsset: {
      resourceName: string;
      campaign: string;
      asset: string;
      fieldType: "LEAD_FORM";
      status: string;
      primaryStatus: string;
    };
    campaign: { id: string };
    asset: { id: string };
  }>
> = {
  "2003004001": [
    {
      campaignAsset: {
        resourceName: "customers/2003004001/campaignAssets/3001001~7001001~LEAD_FORM",
        campaign: "customers/2003004001/campaigns/3001001",
        asset: "customers/2003004001/assets/7001001",
        fieldType: "LEAD_FORM",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
      },
      campaign: { id: "3001001" },
      asset: { id: "7001001" },
    },
  ],
  "2003004002": [
    {
      campaignAsset: {
        resourceName: "customers/2003004002/campaignAssets/3002001~7002001~LEAD_FORM",
        campaign: "customers/2003004002/campaigns/3002001",
        asset: "customers/2003004002/assets/7002001",
        fieldType: "LEAD_FORM",
        status: "ENABLED",
        primaryStatus: "ELIGIBLE",
      },
      campaign: { id: "3002001" },
      asset: { id: "7002001" },
    },
  ],
};

export const MOCK_GOOGLE_CUSTOMER_LEAD_FORM_LINKS_BY_CUSTOMER: Record<
  string,
  Array<{
    customerAsset: {
      resourceName: string;
      asset: string;
      fieldType: "LEAD_FORM";
      status: string;
      primaryStatus: string;
    };
    asset: { id: string };
  }>
> = {
  "2003004001": [],
  "2003004002": [],
};
