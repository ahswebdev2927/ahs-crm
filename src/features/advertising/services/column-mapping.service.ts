import { AppError } from "@/lib/errors/AppError";
import type { ColumnMappingConfig, MappableCrmField } from "../schemas/column-mapping.schema";

export type CrmFieldGroup =
  | "Required"
  | "Contact & Company"
  | "Location"
  | "Details"
  | "Attribution";

export interface CrmFieldDefinition {
  key: MappableCrmField;
  label: string;
  group: CrmFieldGroup;
  required: boolean;
  description: string;
}

export const CRM_FIELD_DEFINITIONS: readonly CrmFieldDefinition[] = [
  {
    key: "name",
    label: "Full Name",
    group: "Required",
    required: true,
    description: "Lead's full name (or map First Name + Last Name instead).",
  },
  {
    key: "firstName",
    label: "First Name",
    group: "Required",
    required: false,
    description: "Combined with Last Name into Full Name if Full Name is not mapped.",
  },
  {
    key: "lastName",
    label: "Last Name",
    group: "Contact & Company",
    required: false,
    description: "Appended to First Name to form the lead's Full Name.",
  },
  {
    key: "phone",
    label: "Phone",
    group: "Required",
    required: true,
    description: "Primary contact phone or mobile number.",
  },
  {
    key: "email",
    label: "Email",
    group: "Contact & Company",
    required: false,
    description: "Lead email address.",
  },
  {
    key: "company",
    label: "Company Name",
    group: "Contact & Company",
    required: false,
    description: "Business or organization name.",
  },
  {
    key: "city",
    label: "City",
    group: "Location",
    required: false,
    description: "Stored as structured location metadata in lead notes.",
  },
  {
    key: "state",
    label: "State",
    group: "Location",
    required: false,
    description: "Stored as structured location metadata in lead notes.",
  },
  {
    key: "address",
    label: "Address",
    group: "Location",
    required: false,
    description: "Stored as structured location metadata in lead notes.",
  },
  {
    key: "requirements",
    label: "Requirements",
    group: "Details",
    required: false,
    description: "Inquiry message or service requirements.",
  },
  {
    key: "notes",
    label: "Notes",
    group: "Details",
    required: false,
    description: "Additional comments or internal notes.",
  },
  {
    key: "priority",
    label: "Priority",
    group: "Details",
    required: false,
    description: "Lead priority (low, medium, high, critical).",
  },
  {
    key: "campaignName",
    label: "Campaign Name",
    group: "Attribution",
    required: false,
    description: "Marketing campaign name for attribution.",
  },
  {
    key: "source",
    label: "Source Details",
    group: "Attribution",
    required: false,
    description: "Custom source label or channel detail.",
  },
  {
    key: "externalLeadId",
    label: "External Lead ID",
    group: "Attribution",
    required: false,
    description: "Unique identifier from the source platform or sheet.",
  },
] as const;

/**
 * Normalized (lowercase alphanumeric) header aliases mapped to target CRM fields.
 */
const HEADER_ALIAS_MAP: Record<string, MappableCrmField> = {
  // Name
  name: "name",
  fullname: "name",
  customername: "name",
  leadname: "name",
  contactname: "name",
  clientname: "name",
  // Split Name
  firstname: "firstName",
  fname: "firstName",
  givenname: "firstName",
  lastname: "lastName",
  lname: "lastName",
  surname: "lastName",
  // Phone
  phone: "phone",
  phonenumber: "phone",
  mobile: "phone",
  mobilenumber: "phone",
  contactnumber: "phone",
  contactno: "phone",
  cell: "phone",
  telephone: "phone",
  whatsapp: "phone",
  whatsappnumber: "phone",
  // Email
  email: "email",
  emailaddress: "email",
  mail: "email",
  // Company
  company: "company",
  companyname: "company",
  businessname: "company",
  organization: "company",
  organisation: "company",
  firm: "company",
  // Location
  city: "city",
  town: "city",
  state: "state",
  province: "state",
  region: "state",
  address: "address",
  streetaddress: "address",
  fulladdress: "address",
  location: "address",
  // Details
  requirements: "requirements",
  requirement: "requirements",
  message: "requirements",
  inquiry: "requirements",
  enquiry: "requirements",
  serviceneeded: "requirements",
  service: "requirements",
  notes: "notes",
  note: "notes",
  comments: "notes",
  comment: "notes",
  description: "notes",
  remarks: "notes",
  priority: "priority",
  // Attribution
  campaign: "campaignName",
  campaignname: "campaignName",
  adcampaign: "campaignName",
  source: "source",
  sourcedetails: "source",
  leadsource: "source",
  channel: "source",
  externalleadid: "externalLeadId",
  leadid: "externalLeadId",
  externalid: "externalLeadId",
  id: "externalLeadId",
};

/**
 * Normalizes a spreadsheet header string for alias matching.
 */
export function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Auto-suggests 1:1 column mappings from spreadsheet header names.
 */
export function suggestColumnMapping(headers: string[]): Record<string, MappableCrmField> {
  const suggestions: Record<string, MappableCrmField> = {};
  const usedTargets = new Set<MappableCrmField>();

  for (const header of headers) {
    const normalized = normalizeHeaderKey(header);
    if (!normalized) continue;

    const candidate = HEADER_ALIAS_MAP[normalized];
    if (!candidate || usedTargets.has(candidate)) continue;

    // Avoid mapping firstName/lastName if full `name` is already mapped, or vice versa if name comes first
    if (candidate === "firstName" && usedTargets.has("name")) continue;
    if (candidate === "lastName" && usedTargets.has("name")) continue;

    suggestions[header] = candidate;
    usedTargets.add(candidate);
  }

  return suggestions;
}

/**
 * Validates that every source column in the mapping exists in the batch's staged headers.
 */
export function validateMappingAgainstHeaders(
  config: ColumnMappingConfig,
  batchHeaders: string[]
): void {
  const headerSet = new Set(batchHeaders);
  const unknownHeaders = Object.keys(config.mappings).filter((h) => !headerSet.has(h));

  if (unknownHeaders.length > 0) {
    throw new AppError(
      `Mapping references unknown spreadsheet columns: ${unknownHeaders.join(", ")}.`,
      400,
      "INVALID_COLUMN_MAPPING"
    );
  }
}

export interface MappedRowPayload {
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  city: string | null;
  state: string | null;
  address: string | null;
  requirements: string | null;
  notes: string | null;
  priority: string | null;
  campaignName: string | null;
  source: string | null;
  externalLeadId: string | null;
}

/**
 * Formats location fields (city, state, address) into a clean notes block.
 */
export function formatLocationNotes(location: {
  city?: string | null;
  state?: string | null;
  address?: string | null;
}): string | null {
  const parts: string[] = [];
  if (location.address?.trim()) parts.push(`Address: ${location.address.trim()}`);
  if (location.city?.trim()) parts.push(`City: ${location.city.trim()}`);
  if (location.state?.trim()) parts.push(`State: ${location.state.trim()}`);
  return parts.length > 0 ? parts.join(" | ") : null;
}

/**
 * Applies a confirmed ColumnMappingConfig to a single raw staged row,
 * ignoring unmapped columns and applying batch-level defaults.
 */
export function applyColumnMappingToRow(
  rawData: Record<string, unknown>,
  config: ColumnMappingConfig
): MappedRowPayload {
  const values: Partial<Record<MappableCrmField, string>> = {};

  for (const [sourceHeader, targetField] of Object.entries(config.mappings)) {
    const rawVal = rawData[sourceHeader];
    if (rawVal !== undefined && rawVal !== null) {
      const trimmed = String(rawVal).trim();
      if (trimmed !== "") {
        values[targetField] = trimmed;
      }
    }
  }

  // Resolve full name from `name` or `firstName` + `lastName`
  const resolvedName =
    values.name ||
    [values.firstName, values.lastName].filter(Boolean).join(" ").trim() ||
    "";

  const city = values.city ?? null;
  const state = values.state ?? null;
  const address = values.address ?? null;

  const locationNote = formatLocationNotes({ city, state, address });
  const baseNotes = values.notes ?? null;
  const combinedNotes = [baseNotes, locationNote].filter(Boolean).join("\n") || null;

  const campaignName =
    values.campaignName || config.defaults?.campaignName?.trim() || null;
  const source =
    values.source || config.defaults?.sourceDetails?.trim() || null;

  return {
    name: resolvedName,
    phone: values.phone ?? null,
    email: values.email ?? null,
    company: values.company ?? null,
    city,
    state,
    address,
    requirements: values.requirements ?? null,
    notes: combinedNotes,
    priority: values.priority ?? null,
    campaignName,
    source,
    externalLeadId: values.externalLeadId ?? null,
  };
}
