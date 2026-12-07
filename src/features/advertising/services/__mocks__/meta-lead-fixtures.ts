/**
 * Synthetic, non-PII Meta Lead Ads fixtures for Phase 2.6 mock-based integration testing.
 * Contains no real tokens, no real phone numbers, and no customer PII.
 */

export const SYNTHETIC_META_LEADS = {
  /** Complete lead with standard fields, location, and custom form questions */
  complete: {
    id: "leadgen_mock_complete_01",
    created_time: "2026-12-07T06:30:00+0000",
    ad_id: "ad_ext_2601",
    ad_name: "Hero Solar Video Ad",
    adset_id: "adset_ext_2601",
    adset_name: "Pune Homeowners 25-55",
    campaign_id: "camp_ext_2601",
    campaign_name: "Summer Solar Campaign",
    form_id: "form_ext_2601",
    is_organic: false,
    platform: "fb",
    field_data: [
      { name: "full_name", values: ["Test Lead Alpha"] },
      { name: "phone_number", values: ["+91 90000 00001"] },
      { name: "email", values: ["alpha@test.invalid"] },
      { name: "company_name", values: ["Alpha Solar Test Co"] },
      { name: "city", values: ["Pune"] },
      { name: "state", values: ["Maharashtra"] },
      { name: "street_address", values: ["123 Test Lane"] },
      { name: "roof_area_sqft", values: ["1500 sq ft"] },
      { name: "preferred_system", values: ["5kW On-Grid"] },
    ],
  },

  /** Partial lead missing phone, email, campaign_id, adset_id, and using first/last name */
  partialMetadataAndFields: {
    id: "leadgen_mock_partial_02",
    created_time: "2026-12-07T07:00:00+0000",
    ad_id: "ad_ext_2601",
    form_id: "form_ext_2601",
    field_data: [
      { name: "first_name", values: ["Test"] },
      { name: "last_name", values: ["Beta"] },
      { name: "monthly_bill_inr", values: ["8500"] },
    ],
  },

  /** Lead with empty field_data (tests Unnamed Lead fallback) and no hierarchy IDs */
  minimalUnnamed: {
    id: "leadgen_mock_minimal_03",
    field_data: [],
  },

  /** Lead with multiple values in a single question and unknown top-level provider fields */
  multiValueAndUnknownFields: {
    id: "leadgen_mock_multi_04",
    created_time: "2026-12-07T07:15:00+0000",
    form_id: "form_ext_2601",
    unexpected_provider_flag: "v27_beta",
    lead_quality_score: 92,
    field_data: [
      { name: "full_name", values: ["Test Lead Gamma"] },
      { name: "phone_number", values: ["09000000004"] },
      { name: "property_types", values: ["Residential", "Commercial"] },
      { name: "custom_note_question", values: ["Call after 4 PM"] },
    ],
  },

  /** Invalid schema response (missing required `id` field) */
  invalidSchemaResponse: {
    created_time: "2026-12-07T07:30:00+0000",
    field_data: [{ name: "full_name", values: ["Invalid Lead"] }],
  },
};
