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

/**
 * Phase 2.10 Comprehensive Deterministic Synthetic Lead Fixtures (16 leads).
 * All entries use authentic Meta Graph API `field_data` payloads (never NormalizedLead).
 * Contains no real PII or live credentials.
 */
export const COMPREHENSIVE_META_LEADS = [
  // 1. Complete valid submission (Campaign 1 / Ad 1 / Form 1)
  {
    id: "leadgen_mock_01_complete",
    created_time: "2026-12-09T09:00:00+0000",
    ad_id: "ad_ahs_mock_01",
    ad_name: "Save 80% on Electricity - Video Ad",
    adset_id: "adset_ahs_mock_01",
    adset_name: "Pune & Mumbai Homeowners 28-55",
    campaign_id: "camp_ahs_mock_01",
    campaign_name: "AHS Residential Solar Q4",
    form_id: "form_ahs_mock_01",
    is_organic: false,
    platform: "fb",
    field_data: [
      { name: "full_name", values: ["Aarav Mock Sharma"] },
      { name: "phone_number", values: ["+91 90000 10001"] },
      { name: "email", values: ["aarav.mock01@ahs-test.invalid"] },
      { name: "city", values: ["Pune"] },
      { name: "state", values: ["Maharashtra"] },
      { name: "street_address", values: ["101 Mock Solar Enclave"] },
      { name: "roof_area_sqft", values: ["1800 sq ft"] },
    ],
  },
  // 2. First/Last name split + Commercial Campaign 2 / Ad 4 / Form 2
  {
    id: "leadgen_mock_02_first_last",
    created_time: "2026-12-09T09:15:00+0000",
    ad_id: "ad_ahs_mock_04",
    ad_name: "Commercial 50kW+ ROI Calculator Ad",
    adset_id: "adset_ahs_mock_03",
    adset_name: "SME Factory & Warehouse Decision Makers",
    campaign_id: "camp_ahs_mock_02",
    campaign_name: "AHS Commercial Rooftop Leads",
    form_id: "form_ahs_mock_02",
    is_organic: false,
    platform: "fb",
    field_data: [
      { name: "first_name", values: ["Priya"] },
      { name: "last_name", values: ["Mock Patel"] },
      { name: "phone_number", values: ["+91 90000 10002"] },
      { name: "email", values: ["priya.mock02@ahs-test.invalid"] },
      { name: "company_name", values: ["Mock Precision Works Pvt Ltd"] },
    ],
  },
  // 3. Missing optional fields (no city, state, company, custom questions)
  {
    id: "leadgen_mock_03_missing_optional",
    created_time: "2026-12-09T09:30:00+0000",
    ad_id: "ad_ahs_mock_02",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    is_organic: false,
    platform: "ig",
    field_data: [
      { name: "full_name", values: ["Rohan Mock Verma"] },
      { name: "phone_number", values: ["+91 90000 10003"] },
      { name: "email", values: ["rohan.mock03@ahs-test.invalid"] },
    ],
  },
  // 4. Missing email
  {
    id: "leadgen_mock_04_missing_email",
    created_time: "2026-12-09T09:45:00+0000",
    ad_id: "ad_ahs_mock_03",
    adset_id: "adset_ahs_mock_02",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Neha Mock Kulkarni"] },
      { name: "phone_number", values: ["+91 90000 10004"] },
      { name: "city", values: ["Bengaluru"] },
    ],
  },
  // 5. Missing phone
  {
    id: "leadgen_mock_05_missing_phone",
    created_time: "2026-12-09T10:00:00+0000",
    ad_id: "ad_ahs_mock_01",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Vikram Mock Iyer"] },
      { name: "email", values: ["vikram.mock05@ahs-test.invalid"] },
      { name: "city", values: ["Mumbai"] },
    ],
  },
  // 6. Invalid phone number
  {
    id: "leadgen_mock_06_invalid_phone",
    created_time: "2026-12-09T10:15:00+0000",
    ad_id: "ad_ahs_mock_02",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Invalid Phone Mock"] },
      { name: "phone_number", values: ["not-a-valid-phone"] },
      { name: "email", values: ["invalidphone.mock06@ahs-test.invalid"] },
    ],
  },
  // 7. International phone number
  {
    id: "leadgen_mock_07_intl_phone",
    created_time: "2026-12-09T10:30:00+0000",
    ad_id: "ad_ahs_mock_04",
    adset_id: "adset_ahs_mock_03",
    campaign_id: "camp_ahs_mock_02",
    form_id: "form_ahs_mock_02",
    field_data: [
      { name: "full_name", values: ["Tariq Mock Al-Mansoor"] },
      { name: "phone_number", values: ["+971 50 000 1007"] },
      { name: "email", values: ["tariq.mock07@ahs-test.invalid"] },
      { name: "company_name", values: ["Gulf Mock Holdings"] },
    ],
  },
  // 8. Custom questions
  {
    id: "leadgen_mock_08_custom_questions",
    created_time: "2026-12-09T10:45:00+0000",
    ad_id: "ad_ahs_mock_03",
    adset_id: "adset_ahs_mock_02",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Siddharth Mock Rao"] },
      { name: "phone_number", values: ["+91 90000 10008"] },
      { name: "email", values: ["siddharth.mock08@ahs-test.invalid"] },
      { name: "roof_area_sqft", values: ["2400"] },
      { name: "monthly_electricity_bill_inr", values: ["14500"] },
      { name: "preferred_callback_window", values: ["Morning 10 AM - 12 PM"] },
    ],
  },
  // 9. Unknown top-level & unknown field_data keys
  {
    id: "leadgen_mock_09_unknown_fields",
    created_time: "2026-12-09T11:00:00+0000",
    ad_id: "ad_ahs_mock_05",
    adset_id: "adset_ahs_mock_03",
    campaign_id: "camp_ahs_mock_02",
    form_id: "form_ahs_mock_02",
    unknown_meta_flag: "beta_v27",
    custom_partner_ref: "ref_999",
    field_data: [
      { name: "full_name", values: ["Ananya Mock Deshmukh"] },
      { name: "phone_number", values: ["+91 90000 10009"] },
      { name: "unmapped_survey_code", values: ["SOLAR_X9"] },
    ],
  },
  // 10. Multiple values in a single field
  {
    id: "leadgen_mock_10_multi_values",
    created_time: "2026-12-09T11:15:00+0000",
    ad_id: "ad_ahs_mock_05",
    adset_id: "adset_ahs_mock_03",
    campaign_id: "camp_ahs_mock_02",
    form_id: "form_ahs_mock_02",
    field_data: [
      { name: "full_name", values: ["Karan Mock Mehta"] },
      { name: "phone_number", values: ["+91 90000 10010"] },
      { name: "email", values: ["karan.mock10@ahs-test.invalid"] },
      { name: "property_types", values: ["Residential", "Commercial", "Warehouse"] },
    ],
  },
  // 11. Duplicate phone A (primary)
  {
    id: "leadgen_mock_11_dup_phone_a",
    created_time: "2026-12-09T11:30:00+0000",
    ad_id: "ad_ahs_mock_01",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Meera Mock Joshi A"] },
      { name: "phone_number", values: ["+91 90000 11111"] },
      { name: "email", values: ["meera.a.mock11@ahs-test.invalid"] },
    ],
  },
  // 12. Duplicate phone B (same digits, different format)
  {
    id: "leadgen_mock_12_dup_phone_b",
    created_time: "2026-12-09T11:35:00+0000",
    ad_id: "ad_ahs_mock_02",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Meera Mock Joshi B"] },
      { name: "phone_number", values: ["09000011111"] },
      { name: "email", values: ["meera.b.mock12@ahs-test.invalid"] },
    ],
  },
  // 13. Matches pre-existing CRM lead by phone/email
  {
    id: "leadgen_mock_13_existing_crm_dup",
    created_time: "2026-12-09T11:45:00+0000",
    ad_id: "ad_ahs_mock_01",
    adset_id: "adset_ahs_mock_01",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Existing CRM Duplicate Mock"] },
      { name: "phone_number", values: ["+91 90000 19999"] },
      { name: "email", values: ["existing.crm.mock@ahs-test.invalid"] },
    ],
  },
  // 14. Older timestamp (48h ago — tests reconciliation lookback)
  {
    id: "leadgen_mock_14_older_timestamp",
    created_time: "2026-12-07T08:00:00+0000",
    ad_id: "ad_ahs_mock_03",
    adset_id: "adset_ahs_mock_02",
    campaign_id: "camp_ahs_mock_01",
    form_id: "form_ahs_mock_01",
    field_data: [
      { name: "full_name", values: ["Devika Mock Nair"] },
      { name: "phone_number", values: ["+91 90000 10014"] },
      { name: "email", values: ["devika.mock14@ahs-test.invalid"] },
    ],
  },
  // 15. Campaign 2 lead (tests weighted percentage assignment)
  {
    id: "leadgen_mock_15_campaign_2",
    created_time: "2026-12-09T12:00:00+0000",
    ad_id: "ad_ahs_mock_04",
    adset_id: "adset_ahs_mock_03",
    campaign_id: "camp_ahs_mock_02",
    form_id: "form_ahs_mock_02",
    field_data: [
      { name: "full_name", values: ["Arjun Mock Bansal"] },
      { name: "phone_number", values: ["+91 90000 10015"] },
      { name: "email", values: ["arjun.mock15@ahs-test.invalid"] },
      { name: "company_name", values: ["Bansal Logistics Mock"] },
    ],
  },
  // 16. Page 2 / Campaign 3 / Form 3 lead
  {
    id: "leadgen_mock_16_page_2_form_3",
    created_time: "2026-12-09T12:15:00+0000",
    ad_id: "ad_ahs_mock_06",
    adset_id: "adset_ahs_mock_04",
    campaign_id: "camp_ahs_mock_03",
    form_id: "form_ahs_mock_03",
    field_data: [
      { name: "full_name", values: ["Sneha Mock Kapoor"] },
      { name: "phone_number", values: ["+91 90000 10016"] },
    ],
  },
] as const;

export const COMPREHENSIVE_META_LEAD_BY_ID: Record<
  string,
  (typeof COMPREHENSIVE_META_LEADS)[number]
> = Object.fromEntries(COMPREHENSIVE_META_LEADS.map((lead) => [lead.id, lead]));
