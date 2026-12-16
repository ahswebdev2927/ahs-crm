import type { AdvertisingPlatform, NormalizedLead } from "../types";
import type {
  MetaGraphLeadFieldDataItem,
  MetaGraphLeadResponse,
} from "../schemas/meta-lead.schema";
import type { NormalizedGoogleLeadSubmission } from "../schemas/google-lead.schema";
import { parseGoogleDateTime } from "../schemas/google-sync.schema";
import type { GoogleWebhookPayload } from "../schemas/google-webhook.schema";
import { formatLocationNotes } from "./column-mapping.service";

/**
 * Normalizes phone numbers to standard 10-digit Indian mobile format
 * or E.164 format for international numbers.
 *
 * Examples:
 * "+91 98765-43210" -> "9876543210"
 * "09876543210"     -> "9876543210"
 * "919876543210"    -> "9876543210"
 * "9876543210"      -> "9876543210"
 */
export function normalizePhoneNumber(raw?: string | null): string | null {
  if (!raw) return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Remove all formatting chars (spaces, hyphens, dots, parentheses)
  let cleaned = trimmed.replace(/[\s\-\.\(\)]/g, "");

  // If starts with '+', keep indicator for international checks
  const isPlus = cleaned.startsWith("+");
  if (isPlus) {
    cleaned = cleaned.substring(1);
  }

  // Handle Indian mobile standard:
  // If 12 digits starting with '91' and valid mobile prefix (6-9)
  if (cleaned.length === 12 && cleaned.startsWith("91") && /^[6-9]/.test(cleaned.substring(2))) {
    cleaned = cleaned.substring(2);
  } else if (cleaned.length === 11 && cleaned.startsWith("0") && /^[6-9]/.test(cleaned.substring(1))) {
    // Leading 0 followed by 10 digits
    cleaned = cleaned.substring(1);
  }

  // If standard 10-digit mobile number starting with 6-9
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    return cleaned;
  }

  // Return cleaned alphanumeric if international or non-standard but non-empty
  return cleaned.length > 0 ? (isPlus ? `+${cleaned}` : cleaned) : null;
}

/**
 * Normalizes email address by trimming, lowercasing, and basic validation.
 */
export function normalizeEmail(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  // Basic RFC 5322 check
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(trimmed)) {
    return null;
  }

  return trimmed;
}

/**
 * Maps raw provider dictionary to standard NormalizedLead object.
 */
export function normalizeLeadPayload(
  raw: Record<string, unknown>,
  platform: AdvertisingPlatform
): NormalizedLead {
  // Helper to extract first non-empty string among possible field aliases
  const getField = (...keys: string[]): string | null => {
    for (const key of keys) {
      const val = raw[key];
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim();
      }
    }
    return null;
  };

  // Resolve Name (Full Name, or First + Last)
  let name = getField("name", "full_name", "fullName", "lead_name", "contact_name", "customer_name");
  if (!name) {
    const firstName = getField("first_name", "firstName");
    const lastName = getField("last_name", "lastName");
    if (firstName || lastName) {
      name = [firstName, lastName].filter(Boolean).join(" ");
    }
  }
  if (!name) {
    name = "Unnamed Lead";
  }

  // Resolve Phone
  const rawPhone = getField("phone", "phone_number", "phoneNumber", "mobile", "contact_number", "contactNumber");
  const phone = normalizePhoneNumber(rawPhone);

  // Resolve Email
  const rawEmail = getField("email", "email_address", "emailAddress", "e_mail");
  const email = normalizeEmail(rawEmail);

  // Resolve Company
  const company = getField("company", "company_name", "companyName", "business_name", "organization");

  // Resolve Requirements & Notes
  const requirements = getField("requirements", "requirement", "message", "inquiry", "service_needed", "service");
  const baseNotes = getField("notes", "note", "comments", "comment", "description");

  // Append structured location fields (city, state, address) to notes if present and not already appended
  const city = getField("city", "town");
  const state = getField("state", "province");
  const address = getField("address", "street_address", "streetAddress");
  const locationNote = formatLocationNotes({ city, state, address });
  const notes =
    locationNote && (!baseNotes || !baseNotes.includes(locationNote))
      ? [baseNotes, locationNote].filter(Boolean).join("\n")
      : baseNotes;

  // Resolve Advertising Metadata
  const externalLeadId = getField("external_lead_id", "externalLeadId", "id", "lead_id", "leadId");
  const campaignId = getField("campaign_id", "campaignId");
  const campaignName = getField("campaign_name", "campaignName", "campaign");
  const adGroupId = getField("ad_group_id", "adGroupId", "adset_id", "adsetId");
  const adGroupName = getField("ad_group_name", "adGroupName", "adset_name", "adsetName");
  const adId = getField("ad_id", "adId");
  const adName = getField("ad_name", "adName");
  const formId = getField("form_id", "formId");
  const formName = getField("form_name", "formName");

  return {
    name,
    phone,
    email,
    company,
    requirements,
    notes,
    platform,
    externalLeadId,
    campaignId,
    campaignName,
    adGroupId,
    adGroupName,
    adId,
    adName,
    formId,
    formName,
    customFields: raw,
  };
}

/**
 * Flattens Meta Lead Ads `field_data` array (`[{ name, values }]`) into a key/value dictionary.
 */
export function flattenMetaFieldData(
  fieldData: MetaGraphLeadFieldDataItem[]
): Record<string, string> {
  const flattened: Record<string, string> = {};

  for (const item of fieldData) {
    const key = item.name.trim();
    if (!key) continue;
    const joined = item.values
      .map((val) => val.trim())
      .filter((val) => val.length > 0)
      .join(", ");

    if (joined.length > 0) {
      flattened[key] = joined;
      const lowerKey = key.toLowerCase();
      if (!(lowerKey in flattened)) {
        flattened[lowerKey] = joined;
      }
    }
  }

  return flattened;
}

export interface MetaLeadNormalizationHints {
  pageId?: string | null;
  formId?: string | null;
  formName?: string | null;
  adId?: string | null;
  adName?: string | null;
  adGroupId?: string | null;
  adGroupName?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  createdTime?: number | null;
}

function toIsoTimestamp(createdTime?: string, fallbackUnixSeconds?: number | null): string | null {
  if (createdTime) {
    const parsed = new Date(createdTime);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  if (typeof fallbackUnixSeconds === "number" && Number.isFinite(fallbackUnixSeconds)) {
    const parsed = new Date(fallbackUnixSeconds * 1000);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return null;
}

/**
 * Normalizes a Meta Graph API Lead Ads payload (`GET /{leadgen_id}`) into the shared
 * `NormalizedLead` contract while preserving custom form responses and partial metadata.
 */
export function normalizeMetaLeadPayload(
  rawLead: MetaGraphLeadResponse,
  hints?: MetaLeadNormalizationHints
): NormalizedLead {
  const flatFields = flattenMetaFieldData(rawLead.field_data ?? []);
  const combinedRaw: Record<string, unknown> = {
    ...flatFields,
    id: rawLead.id,
    external_lead_id: rawLead.id,
    form_id: rawLead.form_id ?? hints?.formId ?? null,
    form_name: hints?.formName ?? null,
    ad_id: rawLead.ad_id ?? hints?.adId ?? null,
    ad_name: rawLead.ad_name ?? hints?.adName ?? null,
    adset_id: rawLead.adset_id ?? hints?.adGroupId ?? null,
    adset_name: rawLead.adset_name ?? hints?.adGroupName ?? null,
    campaign_id: rawLead.campaign_id ?? hints?.campaignId ?? null,
    campaign_name: rawLead.campaign_name ?? hints?.campaignName ?? null,
  };

  const normalized = normalizeLeadPayload(combinedRaw, "meta");

  return {
    ...normalized,
    pageId: hints?.pageId ?? null,
    submittedAt: toIsoTimestamp(rawLead.created_time, hints?.createdTime),
    customFields: {
      fieldData: rawLead.field_data ?? [],
      flattenedFields: flatFields,
      isOrganic: rawLead.is_organic ?? null,
      providerPlatform: rawLead.platform ?? null,
    },
  };
}

const GOOGLE_STANDARD_FIELD_MAP: Record<string, string> = {
  FULL_NAME: "full_name",
  FIRST_NAME: "first_name",
  LAST_NAME: "last_name",
  PHONE_NUMBER: "phone_number",
  WORK_PHONE: "phone_number",
  EMAIL: "email",
  WORK_EMAIL: "email",
  COMPANY_NAME: "company_name",
  WORK_COMPANY_NAME: "company_name",
  CITY: "city",
  REGION: "state",
  STATE: "state",
  STREET_ADDRESS: "street_address",
  POSTAL_CODE: "postal_code",
  COUNTRY: "country",
  JOB_TITLE: "job_title",
};

export interface GoogleLeadNormalizationHints {
  formId?: string | null;
  formName?: string | null;
  adId?: string | null;
  adName?: string | null;
  adGroupId?: string | null;
  adGroupName?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  gclId?: string | null;
  receivedAt?: string | null;
}

export type GoogleLeadNormalizationSource =
  | { kind: "api"; submission: NormalizedGoogleLeadSubmission }
  | { kind: "webhook"; payload: GoogleWebhookPayload };

function assignGoogleField(
  target: Record<string, string>,
  rawKey: string | undefined,
  rawValue: string | undefined
): void {
  const key = rawKey?.trim();
  const value = rawValue?.trim();
  if (!key || !value) return;

  const canonicalKey = GOOGLE_STANDARD_FIELD_MAP[key.toUpperCase()];
  if (canonicalKey && !(canonicalKey in target)) {
    target[canonicalKey] = value;
  }
  if (!(key in target)) {
    target[key] = value;
  }
  const lowerKey = key.toLowerCase();
  if (!(lowerKey in target)) {
    target[lowerKey] = value;
  }
}

/**
 * Normalizes a Google Lead Form submission (from Google Ads API `lead_form_submission_data`
 * or sanitized webhook `user_column_data` fallback) into the shared `NormalizedLead` contract.
 */
export function normalizeGoogleLeadPayload(
  source: GoogleLeadNormalizationSource,
  hints?: GoogleLeadNormalizationHints
): NormalizedLead {
  const flatFields: Record<string, string> = {};
  const customQuestions: Array<{ question: string; answer: string }> = [];

  if (source.kind === "api") {
    for (const item of source.submission.fields) {
      assignGoogleField(flatFields, item.fieldType, item.fieldValue);
    }
    for (const item of source.submission.customFields) {
      assignGoogleField(flatFields, item.questionText, item.fieldValue);
      customQuestions.push({
        question: item.questionText,
        answer: item.fieldValue,
      });
    }
  } else {
    for (const col of source.payload.user_column_data) {
      const value = col.string_value?.trim();
      if (!value) continue;
      const key = col.column_id?.trim() || col.column_name?.trim();
      if (!key) continue;

      const isStandard = Boolean(GOOGLE_STANDARD_FIELD_MAP[key.toUpperCase()]);
      assignGoogleField(flatFields, key, value);
      if (col.column_name && col.column_name.trim() !== key) {
        assignGoogleField(flatFields, col.column_name, value);
      }
      if (!isStandard) {
        customQuestions.push({
          question: col.column_name?.trim() || key,
          answer: value,
        });
      }
    }
  }

  const externalLeadId =
    source.kind === "api" ? source.submission.id : source.payload.lead_id;
  const formId =
    (source.kind === "api" ? source.submission.formId : source.payload.form_id) ??
    hints?.formId ??
    null;
  const campaignId =
    (source.kind === "api"
      ? source.submission.campaignId
      : source.payload.campaign_id) ??
    hints?.campaignId ??
    null;
  const adGroupId =
    (source.kind === "api"
      ? source.submission.adGroupId
      : source.payload.adgroup_id) ??
    hints?.adGroupId ??
    null;
  const adId =
    (source.kind === "api"
      ? source.submission.adId
      : source.payload.creative_id) ??
    hints?.adId ??
    null;
  const gclId =
    (source.kind === "api" ? source.submission.gclid : source.payload.gcl_id) ??
    hints?.gclId ??
    null;

  const combinedRaw: Record<string, unknown> = {
    ...flatFields,
    id: externalLeadId,
    external_lead_id: externalLeadId,
    form_id: formId,
    form_name: hints?.formName ?? null,
    ad_id: adId,
    ad_name: hints?.adName ?? null,
    ad_group_id: adGroupId,
    ad_group_name: hints?.adGroupName ?? null,
    campaign_id: campaignId,
    campaign_name: hints?.campaignName ?? null,
  };

  const normalized = normalizeLeadPayload(combinedRaw, "google");
  const apiSubmittedDate =
    source.kind === "api"
      ? parseGoogleDateTime(source.submission.submissionDateTime)
      : null;
  const submittedAt =
    apiSubmittedDate?.toISOString() ?? toIsoTimestamp(hints?.receivedAt ?? undefined);

  return {
    ...normalized,
    submittedAt,
    customFields: {
      source: source.kind,
      gclId,
      flattenedFields: flatFields,
      customQuestions,
    },
  };
}
