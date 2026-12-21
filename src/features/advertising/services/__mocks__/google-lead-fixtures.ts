/**
 * Synthetic Google Ads Lead Form submission fixtures (both GAQL `lead_form_submission_data`
 * and webhook `user_column_data` representations).
 */

export interface MockGoogleLeadFixture {
  id: string;
  label: string;
  customerId: string;
  formId: string;
  campaignId: string;
  adGroupId: string;
  adId: string;
  gclid: string;
  submissionDateTime: string;
  isTest: boolean;
  fields: Array<{ fieldType: string; fieldValue: string }>;
  customFields: Array<{ questionText: string; fieldValue: string }>;
  webhookColumns: Array<{ column_id: string; column_name: string; string_value: string }>;
}

export const COMPREHENSIVE_GOOGLE_LEADS: MockGoogleLeadFixture[] = [
  {
    id: "glead_mock_01_complete",
    label: "glead_mock_01_complete (Rohan Kulkarni - Bangalore Deep Cleaning)",
    customerId: "2003004001",
    formId: "7001001",
    campaignId: "3001001",
    adGroupId: "5001001",
    adId: "6001001",
    gclid: "Cj0KCQjwmocks01CompleteGclid",
    submissionDateTime: "2026-12-20 10:15:30",
    isTest: false,
    fields: [
      { fieldType: "FULL_NAME", fieldValue: "Rohan Kulkarni" },
      { fieldType: "PHONE_NUMBER", fieldValue: "+919845011223" },
      { fieldType: "EMAIL", fieldValue: "rohan.kulkarni@example.in" },
      { fieldType: "CITY", fieldValue: "Bengaluru" },
    ],
    customFields: [
      { questionText: "Property size (BHK)?", fieldValue: "3 BHK Apartment" },
    ],
    webhookColumns: [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Rohan Kulkarni" },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919845011223" },
      { column_id: "EMAIL", column_name: "User Email", string_value: "rohan.kulkarni@example.in" },
      { column_id: "CITY", column_name: "City", string_value: "Bengaluru" },
      { column_id: "CUSTOM_0", column_name: "Property size (BHK)?", string_value: "3 BHK Apartment" },
    ],
  },
  {
    id: "glead_mock_02_duplicate_phone",
    label: "glead_mock_02_duplicate_phone (Ananya Sharma - Deduplication Test)",
    customerId: "2003004001",
    formId: "7001001",
    campaignId: "3001001",
    adGroupId: "5001001",
    adId: "6001001",
    gclid: "Cj0KCQjwmocks02DuplicateGclid",
    submissionDateTime: "2026-12-20 11:05:00",
    isTest: false,
    fields: [
      { fieldType: "FULL_NAME", fieldValue: "Ananya Sharma" },
      { fieldType: "PHONE_NUMBER", fieldValue: "+919880099112" },
      { fieldType: "EMAIL", fieldValue: "ananya.sharma@example.in" },
      { fieldType: "CITY", fieldValue: "Bengaluru" },
    ],
    customFields: [
      { questionText: "Property size (BHK)?", fieldValue: "2 BHK Villa" },
    ],
    webhookColumns: [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Ananya Sharma" },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919880099112" },
      { column_id: "EMAIL", column_name: "User Email", string_value: "ananya.sharma@example.in" },
      { column_id: "CITY", column_name: "City", string_value: "Bengaluru" },
    ],
  },
  {
    id: "glead_mock_03_test_flag",
    label: "glead_mock_03_test_flag (Test Lead Flagged Submission)",
    customerId: "2003004001",
    formId: "7001001",
    campaignId: "3001001",
    adGroupId: "5001001",
    adId: "6001001",
    gclid: "TeSt-GcLiD-003",
    submissionDateTime: "2026-12-20 11:30:00",
    isTest: true,
    fields: [
      { fieldType: "FULL_NAME", fieldValue: "Google Ads Test Lead" },
      { fieldType: "PHONE_NUMBER", fieldValue: "+919900000003" },
      { fieldType: "EMAIL", fieldValue: "test-lead@example.in" },
    ],
    customFields: [],
    webhookColumns: [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Google Ads Test Lead" },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919900000003" },
      { column_id: "EMAIL", column_name: "User Email", string_value: "test-lead@example.in" },
    ],
  },
  {
    id: "glead_mock_04_missing_contact",
    label: "glead_mock_04_missing_contact (Missing Phone & Email)",
    customerId: "2003004001",
    formId: "7001001",
    campaignId: "3001001",
    adGroupId: "5001001",
    adId: "6001001",
    gclid: "Cj0KCQjwmocks04MissingContact",
    submissionDateTime: "2026-12-20 12:00:00",
    isTest: false,
    fields: [
      { fieldType: "FULL_NAME", fieldValue: "Incomplete Prospect" },
      { fieldType: "CITY", fieldValue: "Bengaluru" },
    ],
    customFields: [],
    webhookColumns: [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Incomplete Prospect" },
      { column_id: "CITY", column_name: "City", string_value: "Bengaluru" },
    ],
  },
  {
    id: "glead_mock_05_campaign_b",
    label: "glead_mock_05_campaign_b (Vikram Reddy - Hyderabad Painting)",
    customerId: "2003004002",
    formId: "7002001",
    campaignId: "3002001",
    adGroupId: "5002001",
    adId: "6002001",
    gclid: "Cj0KCQjwmocks05HyderabadGclid",
    submissionDateTime: "2026-12-20 14:20:00",
    isTest: false,
    fields: [
      { fieldType: "FULL_NAME", fieldValue: "Vikram Reddy" },
      { fieldType: "PHONE_NUMBER", fieldValue: "+919701234567" },
      { fieldType: "EMAIL", fieldValue: "vikram.reddy@example.in" },
      { fieldType: "CITY", fieldValue: "Hyderabad" },
    ],
    customFields: [
      { questionText: "Interior or Exterior painting?", fieldValue: "Both Interior & Exterior" },
    ],
    webhookColumns: [
      { column_id: "FULL_NAME", column_name: "Full Name", string_value: "Vikram Reddy" },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919701234567" },
      { column_id: "EMAIL", column_name: "User Email", string_value: "vikram.reddy@example.in" },
      { column_id: "CITY", column_name: "City", string_value: "Hyderabad" },
      {
        column_id: "CUSTOM_0",
        column_name: "Interior or Exterior painting?",
        string_value: "Both Interior & Exterior",
      },
    ],
  },
];

export const COMPREHENSIVE_GOOGLE_LEAD_BY_ID: Record<string, MockGoogleLeadFixture> =
  Object.fromEntries(COMPREHENSIVE_GOOGLE_LEADS.map((lead) => [lead.id, lead]));
