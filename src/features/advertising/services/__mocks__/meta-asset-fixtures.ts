import type {
  MetaGraphAdAccount,
  MetaGraphBusiness,
  MetaGraphPage,
} from "../../schemas/meta-discovery.schema";
import type {
  MetaGraphAd,
  MetaGraphAdSet,
  MetaGraphCampaign,
  MetaGraphLeadForm,
} from "../../schemas/meta-sync.schema";

/**
 * Deterministic fictional AHS Meta Business advertising environment.
 * Hierarchy:
 * - 1 Meta Business (biz_ahs_mock_01)
 * - 2 Facebook Pages (page_ahs_mock_01, page_ahs_mock_02)
 * - 2 Ad Accounts (act_ahs_mock_01, act_ahs_mock_02)
 * - 3 Campaigns (camp_ahs_mock_01..03)
 * - 4 Ad Sets (adset_ahs_mock_01..04)
 * - 6 Ads (ad_ahs_mock_01..06)
 * - 3 Lead Forms (form_ahs_mock_01..03)
 */

export const MOCK_META_USER_PROFILE = {
  id: "meta_user_ahs_mock_01",
  name: "AHS Mock Marketing Admin",
};

export const MOCK_META_BUSINESSES: MetaGraphBusiness[] = [
  {
    id: "biz_ahs_mock_01",
    name: "AHS Solar & Home Solutions (Mock Business)",
  },
];

export const MOCK_META_PAGES: MetaGraphPage[] = [
  {
    id: "page_ahs_mock_01",
    name: "AHS Solar Official",
    category: "Solar Energy Company",
    access_token: "mock_meta_page_token_01",
    tasks: ["MANAGE", "ADVERTISE", "CREATE_CONTENT", "MODERATE", "ANALYZE"],
    business: MOCK_META_BUSINESSES[0],
  },
  {
    id: "page_ahs_mock_02",
    name: "AHS Energy Advisors",
    category: "Energy Service",
    access_token: "mock_meta_page_token_02",
    tasks: ["MANAGE", "ADVERTISE", "ANALYZE"],
    business: MOCK_META_BUSINESSES[0],
  },
];

export const MOCK_META_AD_ACCOUNTS: MetaGraphAdAccount[] = [
  {
    id: "act_ahs_mock_01",
    account_id: "1001001001",
    name: "AHS Primary Lead Gen (INR)",
    currency: "INR",
    timezone_name: "Asia/Kolkata",
    account_status: 1,
    user_tasks: ["MANAGE", "ADVERTISE", "ANALYZE"],
    business: MOCK_META_BUSINESSES[0],
  },
  {
    id: "act_ahs_mock_02",
    account_id: "1001001002",
    name: "AHS Regional Expansion (INR)",
    currency: "INR",
    timezone_name: "Asia/Kolkata",
    account_status: 1,
    user_tasks: ["MANAGE", "ADVERTISE", "ANALYZE"],
    business: MOCK_META_BUSINESSES[0],
  },
];

export const MOCK_META_CAMPAIGNS_BY_ACCOUNT: Record<string, MetaGraphCampaign[]> = {
  act_ahs_mock_01: [
    {
      id: "camp_ahs_mock_01",
      name: "AHS Residential Solar Q4",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      objective: "OUTCOME_LEADS",
      daily_budget: "250000", // ₹2,500.00 in paise
      start_time: "2026-11-01T00:00:00+0530",
      stop_time: "2026-12-31T23:59:59+0530",
    },
    {
      id: "camp_ahs_mock_02",
      name: "AHS Commercial Rooftop Leads",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      objective: "LEAD_GENERATION",
      lifetime_budget: "15000000", // ₹1,50,000.00 in paise
      start_time: "2026-11-10T00:00:00+0530",
      stop_time: "2026-12-31T23:59:59+0530",
    },
  ],
  act_ahs_mock_02: [
    {
      id: "camp_ahs_mock_03",
      name: "AHS Regional Callback Drive",
      status: "PAUSED",
      effective_status: "PAUSED",
      objective: "OUTCOME_LEADS",
      daily_budget: "120000", // ₹1,200.00 in paise
      start_time: "2026-11-15T00:00:00+0530",
    },
  ],
};

export const MOCK_META_ADSETS_BY_CAMPAIGN: Record<string, MetaGraphAdSet[]> = {
  camp_ahs_mock_01: [
    {
      id: "adset_ahs_mock_01",
      name: "Pune & Mumbai Homeowners 28-55",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      campaign_id: "camp_ahs_mock_01",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
    },
    {
      id: "adset_ahs_mock_02",
      name: "Bengaluru Villa Owners 30-60",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      campaign_id: "camp_ahs_mock_01",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
    },
  ],
  camp_ahs_mock_02: [
    {
      id: "adset_ahs_mock_03",
      name: "SME Factory & Warehouse Decision Makers",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      campaign_id: "camp_ahs_mock_02",
      optimization_goal: "QUALITY_LEAD",
      billing_event: "IMPRESSIONS",
    },
  ],
  camp_ahs_mock_03: [
    {
      id: "adset_ahs_mock_04",
      name: "Tier-2 Cities Broad Interest",
      status: "PAUSED",
      effective_status: "PAUSED",
      campaign_id: "camp_ahs_mock_03",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
    },
  ],
};

export const MOCK_META_ADS_BY_ADSET: Record<string, MetaGraphAd[]> = {
  adset_ahs_mock_01: [
    {
      id: "ad_ahs_mock_01",
      name: "Save 80% on Electricity - Video Ad",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      adset_id: "adset_ahs_mock_01",
      campaign_id: "camp_ahs_mock_01",
      creative: {
        id: "cre_ahs_mock_01",
        object_story_spec: {
          page_id: "page_ahs_mock_01",
          video_data: {
            call_to_action: {
              type: "SIGN_UP",
              value: { lead_gen_form_id: "form_ahs_mock_01" },
            },
          },
        },
      },
    },
    {
      id: "ad_ahs_mock_02",
      name: "Zero Down EMI Solar Carousel",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      adset_id: "adset_ahs_mock_01",
      campaign_id: "camp_ahs_mock_01",
      creative: {
        id: "cre_ahs_mock_02",
        object_story_spec: {
          page_id: "page_ahs_mock_01",
          link_data: {
            call_to_action: {
              type: "GET_QUOTE",
              value: { lead_gen_form_id: "form_ahs_mock_01" },
            },
          },
        },
      },
    },
  ],
  adset_ahs_mock_02: [
    {
      id: "ad_ahs_mock_03",
      name: "Bengaluru Rooftop Subsidy Static Ad",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      adset_id: "adset_ahs_mock_02",
      campaign_id: "camp_ahs_mock_01",
      creative: {
        id: "cre_ahs_mock_03",
        object_story_spec: {
          page_id: "page_ahs_mock_01",
          link_data: {
            call_to_action: {
              type: "LEARN_MORE",
              value: { lead_gen_form_id: "form_ahs_mock_01" },
            },
          },
        },
      },
    },
  ],
  adset_ahs_mock_03: [
    {
      id: "ad_ahs_mock_04",
      name: "Commercial 50kW+ ROI Calculator Ad",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      adset_id: "adset_ahs_mock_03",
      campaign_id: "camp_ahs_mock_02",
      creative: {
        id: "cre_ahs_mock_04",
        object_story_spec: {
          page_id: "page_ahs_mock_01",
          link_data: {
            call_to_action: {
              type: "GET_QUOTE",
              value: { lead_gen_form_id: "form_ahs_mock_02" },
            },
          },
        },
      },
    },
    {
      id: "ad_ahs_mock_05",
      name: "Industrial Solar Case Study Video",
      status: "ACTIVE",
      effective_status: "ACTIVE",
      adset_id: "adset_ahs_mock_03",
      campaign_id: "camp_ahs_mock_02",
      creative: {
        id: "cre_ahs_mock_05",
        object_story_spec: {
          page_id: "page_ahs_mock_01",
          video_data: {
            call_to_action: {
              type: "SIGN_UP",
              value: { lead_gen_form_id: "form_ahs_mock_02" },
            },
          },
        },
      },
    },
  ],
  adset_ahs_mock_04: [
    {
      id: "ad_ahs_mock_06",
      name: "Free Site Survey Callback Ad",
      status: "PAUSED",
      effective_status: "PAUSED",
      adset_id: "adset_ahs_mock_04",
      campaign_id: "camp_ahs_mock_03",
      creative: {
        id: "cre_ahs_mock_06",
        object_story_spec: {
          page_id: "page_ahs_mock_02",
          link_data: {
            call_to_action: {
              type: "CALL_NOW",
              value: { lead_gen_form_id: "form_ahs_mock_03" },
            },
          },
        },
      },
    },
  ],
};

export const MOCK_META_LEAD_FORMS_BY_PAGE: Record<string, MetaGraphLeadForm[]> = {
  page_ahs_mock_01: [
    {
      id: "form_ahs_mock_01",
      name: "Residential Solar Inquiry Form",
      status: "ACTIVE",
      locale: "en_IN",
      leads_count: 10,
      created_time: "2026-11-01T08:00:00+0000",
      questions: [
        { key: "full_name", label: "Full Name", type: "FULL_NAME" },
        { key: "phone_number", label: "Phone Number", type: "PHONE" },
        { key: "email", label: "Email", type: "EMAIL" },
        { key: "city", label: "City", type: "CITY" },
        { key: "roof_area_sqft", label: "Approximate Roof Area (sq ft)", type: "CUSTOM" },
      ],
    },
    {
      id: "form_ahs_mock_02",
      name: "Commercial Rooftop Quote Form",
      status: "ACTIVE",
      locale: "en_IN",
      leads_count: 4,
      created_time: "2026-11-10T09:30:00+0000",
      questions: [
        { key: "first_name", label: "First Name", type: "FIRST_NAME" },
        { key: "last_name", label: "Last Name", type: "LAST_NAME" },
        { key: "phone_number", label: "Business Phone", type: "PHONE" },
        { key: "email", label: "Work Email", type: "EMAIL" },
        { key: "company_name", label: "Company Name", type: "COMPANY_NAME" },
      ],
    },
  ],
  page_ahs_mock_02: [
    {
      id: "form_ahs_mock_03",
      name: "Quick Callback Form",
      status: "ACTIVE",
      locale: "en_IN",
      leads_count: 2,
      created_time: "2026-11-15T10:00:00+0000",
      questions: [
        { key: "full_name", label: "Full Name", type: "FULL_NAME" },
        { key: "phone_number", label: "Phone Number", type: "PHONE" },
      ],
    },
  ],
};
