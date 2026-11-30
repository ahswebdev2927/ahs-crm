import { createLeadSchema, leadPriorityEnum } from "@/features/leads/schemas/lead.schema";
import type { AdvertisingPlatform } from "../types";
import type { ColumnMappingConfig } from "../schemas/column-mapping.schema";
import type {
  ImportRulesConfig,
  RowDisposition,
  RowValidationIssue,
  RowValidationStatus,
  ValidationSummary,
} from "../schemas/import-preview.schema";
import { applyColumnMappingToRow, type MappedRowPayload } from "./column-mapping.service";
import { normalizeEmail, normalizePhoneNumber } from "./lead-normalizer.service";
import {
  checkDuplicateInContext,
  type BatchDuplicateContext,
} from "./lead-deduplication.service";
import {
  computeDispositionSummary,
  DEFAULT_IMPORT_RULES,
  resolveRowDisposition,
} from "./import-rules.service";

const emailValidationSchema = createLeadSchema.shape.email;

export interface CampaignValidationLookup {
  /** Lowercased campaign name -> { id, name, hasActiveAssignment } */
  byLowerName: Map<string, { id: string; name: string; hasActiveAssignment: boolean }>;
}

export interface StagedRowInput {
  id: string;
  rowNumber: number;
  sheetName: string;
  rawData: Record<string, unknown>;
}

export interface ValidatedRowResult {
  id: string;
  rowNumber: number;
  sheetName: string;
  mapped: MappedRowPayload;
  normalizedPhone: string | null;
  normalizedEmail: string | null;
  validationStatus: RowValidationStatus;
  disposition: RowDisposition;
  issues: RowValidationIssue[];
}

/**
 * Validates a normalized phone string:
 * - Standard 10-digit Indian mobile: [6-9]\d{9}
 * - International E.164: +[1-9]\d{6,14}
 */
export function isValidNormalizedPhone(normalizedPhone: string | null): boolean {
  if (!normalizedPhone) return false;
  if (/^[6-9]\d{9}$/.test(normalizedPhone)) return true;
  if (/^\+[1-9]\d{6,14}$/.test(normalizedPhone)) return true;
  return false;
}

/**
 * Validates a single row using pre-fetched duplicate and campaign contexts.
 * Status precedence: invalid > duplicate > warning > valid.
 */
export function validateSingleRow(params: {
  row: StagedRowInput;
  mappingConfig: ColumnMappingConfig;
  platform: AdvertisingPlatform;
  duplicateContext: BatchDuplicateContext;
  campaignLookup: CampaignValidationLookup;
  seenPhones: Map<string, number>;
  seenEmails: Map<string, number>;
  seenExternalIds: Map<string, number>;
  importRules?: ImportRulesConfig;
}): ValidatedRowResult {
  const {
    row,
    mappingConfig,
    duplicateContext,
    campaignLookup,
    seenPhones,
    seenEmails,
    seenExternalIds,
    importRules = DEFAULT_IMPORT_RULES,
  } = params;

  const mapped = applyColumnMappingToRow(row.rawData, mappingConfig);
  const issues: RowValidationIssue[] = [];

  // 1. Required Name (min 2 chars per createLeadSchema)
  if (!mapped.name || mapped.name.trim().length < 2) {
    issues.push({
      code: "MISSING_OR_SHORT_NAME",
      field: "name",
      severity: "error",
      message: !mapped.name
        ? "Missing required lead name."
        : "Lead name must be at least 2 characters.",
      originalValue: mapped.name || null,
    });
  }

  // 2. Required Phone & Format Validation
  const normalizedPhone = normalizePhoneNumber(mapped.phone);
  if (!mapped.phone || mapped.phone.trim() === "") {
    issues.push({
      code: "MISSING_PHONE",
      field: "phone",
      severity: "error",
      message: "Missing required phone number.",
      originalValue: null,
    });
  } else if (!isValidNormalizedPhone(normalizedPhone)) {
    issues.push({
      code: "INVALID_PHONE",
      field: "phone",
      severity: "error",
      message: `Invalid phone number "${mapped.phone}". Expected a 10-digit Indian mobile or valid E.164 international number.`,
      originalValue: mapped.phone,
    });
  }

  // 3. Optional Email Validation (warning: user can Allow or Reject)
  let normalizedEmail: string | null = null;
  if (mapped.email && mapped.email.trim() !== "") {
    const emailParsed = emailValidationSchema.safeParse(mapped.email);
    if (!emailParsed.success) {
      issues.push({
        code: "INVALID_EMAIL",
        field: "email",
        severity: "warning",
        message: `Invalid email address "${mapped.email}". Can be allowed (omitted from CRM email) or rejected.`,
        originalValue: mapped.email,
      });
    } else {
      normalizedEmail = normalizeEmail(mapped.email);
    }
  }

  // 4. Optional Priority Validation (unsupported value -> Warning, preserve original value)
  if (mapped.priority && mapped.priority.trim() !== "") {
    const priorityParsed = leadPriorityEnum.safeParse(mapped.priority.trim().toLowerCase());
    if (!priorityParsed.success) {
      issues.push({
        code: "UNSUPPORTED_PRIORITY",
        field: "priority",
        severity: "warning",
        message: `Unsupported priority "${mapped.priority}". Allowed values: low, medium, high, critical.`,
        originalValue: mapped.priority,
      });
    }
  }

  // 5. Campaign & Assignment Reference Validation (case-insensitive)
  if (mapped.campaignName && mapped.campaignName.trim() !== "") {
    const matchedCampaign = campaignLookup.byLowerName.get(
      mapped.campaignName.trim().toLowerCase()
    );
    if (!matchedCampaign) {
      issues.push({
        code: "UNMATCHED_CAMPAIGN",
        field: "campaignName",
        severity: "warning",
        message: `Campaign "${mapped.campaignName}" was not found in CRM. Original name will be preserved as attribution metadata and routed via default rules.`,
        originalValue: mapped.campaignName,
        metadata: {
          campaignId: null,
          hasActiveAssignment: false,
        },
      });
    } else if (!matchedCampaign.hasActiveAssignment) {
      issues.push({
        code: "CAMPAIGN_NO_ACTIVE_ASSIGNMENT",
        field: "campaignName",
        severity: "warning",
        message: `Campaign "${matchedCampaign.name}" has no active assignment rules. Lead will fall back to default/unassigned routing.`,
        originalValue: mapped.campaignName,
        metadata: {
          campaignId: matchedCampaign.id,
          hasActiveAssignment: false,
        },
      });
    }
  }

  // 6. Duplicate Detection (In-file + Shared CRM/Incoming Deduplication)
  // Only record in-file keys from non-invalid rows so rejected rows do not poison subsequent valid rows.
  const hasFieldError = issues.some((i) => i.severity === "error");
  const validPhoneKey = isValidNormalizedPhone(normalizedPhone) ? normalizedPhone : null;
  const extIdKey = mapped.externalLeadId?.trim() || null;

  // 6a. Check In-File Duplicates
  if (extIdKey && seenExternalIds.has(extIdKey)) {
    const firstRowNumber = seenExternalIds.get(extIdKey)!;
    issues.push({
      code: "IN_FILE_DUPLICATE_EXTERNAL_ID",
      field: "externalLeadId",
      severity: "duplicate",
      message: `Duplicate External Lead ID within file (first seen on row ${firstRowNumber}).`,
      originalValue: extIdKey,
      metadata: {
        duplicateSource: "in_file",
        matchedField: "externalLeadId",
        firstRowNumber,
      },
    });
  } else if (validPhoneKey && seenPhones.has(validPhoneKey)) {
    const firstRowNumber = seenPhones.get(validPhoneKey)!;
    issues.push({
      code: "IN_FILE_DUPLICATE_PHONE",
      field: "phone",
      severity: "duplicate",
      message: `Duplicate phone number within file (first seen on row ${firstRowNumber}).`,
      originalValue: mapped.phone,
      metadata: {
        duplicateSource: "in_file",
        matchedField: "phone",
        firstRowNumber,
      },
    });
  } else if (normalizedEmail && seenEmails.has(normalizedEmail)) {
    const firstRowNumber = seenEmails.get(normalizedEmail)!;
    issues.push({
      code: "IN_FILE_DUPLICATE_EMAIL",
      field: "email",
      severity: "duplicate",
      message: `Duplicate email address within file (first seen on row ${firstRowNumber}).`,
      originalValue: mapped.email,
      metadata: {
        duplicateSource: "in_file",
        matchedField: "email",
        firstRowNumber,
      },
    });
  }

  // Track first non-invalid occurrence for subsequent rows
  if (!hasFieldError) {
    if (extIdKey && !seenExternalIds.has(extIdKey)) {
      seenExternalIds.set(extIdKey, row.rowNumber);
    }
    if (validPhoneKey && !seenPhones.has(validPhoneKey)) {
      seenPhones.set(validPhoneKey, row.rowNumber);
    }
    if (normalizedEmail && !seenEmails.has(normalizedEmail)) {
      seenEmails.set(normalizedEmail, row.rowNumber);
    }
  }

  // 6b. Check Existing CRM Leads & Incoming Leads (via shared deduplication context)
  const crmDup = checkDuplicateInContext(
    {
      phone: validPhoneKey,
      email: normalizedEmail,
      externalLeadId: extIdKey,
    },
    duplicateContext
  );

  if (crmDup.isDuplicate && crmDup.matchedField) {
    const source = crmDup.type === "external_id" ? "incoming_lead" : "crm_lead";
    const matchedLabel =
      crmDup.matchedField === "externalLeadId"
        ? "External Lead ID"
        : crmDup.matchedField === "phone"
        ? "phone number"
        : "email address";

    issues.push({
      code:
        source === "incoming_lead"
          ? "EXISTING_INCOMING_DUPLICATE"
          : "EXISTING_CRM_DUPLICATE",
      field: crmDup.matchedField,
      severity: "duplicate",
      message:
        source === "incoming_lead"
          ? `Repeated submission: ${matchedLabel} was already ingested.`
          : `Possible duplicate: ${matchedLabel} matches an existing CRM lead.`,
      originalValue:
        crmDup.matchedField === "phone"
          ? mapped.phone
          : crmDup.matchedField === "email"
          ? mapped.email
          : extIdKey,
      metadata: {
        duplicateSource: source,
        matchedField: crmDup.matchedField,
        existingLeadId: crmDup.existingLeadId ?? null,
        existingLeadName: crmDup.existingLeadName ?? null,
      },
    });
  }

  // 7. Determine Final Status with Precedence: invalid > duplicate > warning > valid
  const hasError = issues.some((i) => i.severity === "error");
  const hasDup = issues.some((i) => i.severity === "duplicate");
  const hasWarning = issues.some((i) => i.severity === "warning");

  const validationStatus: RowValidationStatus = hasError
    ? "invalid"
    : hasDup
    ? "duplicate"
    : hasWarning
    ? "warning"
    : "valid";

  const disposition = resolveRowDisposition(validationStatus, issues, importRules);

  return {
    id: row.id,
    rowNumber: row.rowNumber,
    sheetName: row.sheetName,
    mapped,
    normalizedPhone,
    normalizedEmail,
    validationStatus,
    disposition,
    issues,
  };
}

/**
 * Validates all staged rows in a batch and computes the ValidationSummary.
 */
export function validateImportBatchRows(params: {
  rows: StagedRowInput[];
  mappingConfig: ColumnMappingConfig;
  platform: AdvertisingPlatform;
  duplicateContext: BatchDuplicateContext;
  campaignLookup: CampaignValidationLookup;
  importRules?: ImportRulesConfig;
}): { results: ValidatedRowResult[]; summary: ValidationSummary } {
  const importRules = params.importRules ?? DEFAULT_IMPORT_RULES;
  const seenPhones = new Map<string, number>();
  const seenEmails = new Map<string, number>();
  const seenExternalIds = new Map<string, number>();

  let validCount = 0;
  let warningCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  const results = params.rows.map((row) => {
    const result = validateSingleRow({
      row,
      mappingConfig: params.mappingConfig,
      platform: params.platform,
      duplicateContext: params.duplicateContext,
      campaignLookup: params.campaignLookup,
      seenPhones,
      seenEmails,
      seenExternalIds,
      importRules,
    });

    if (result.validationStatus === "valid") validCount++;
    else if (result.validationStatus === "warning") warningCount++;
    else if (result.validationStatus === "duplicate") duplicateCount++;
    else invalidCount++;

    return result;
  });

  const dispositionSummary = computeDispositionSummary(
    results.map((r) => r.disposition)
  );

  const summary: ValidationSummary = {
    validCount,
    warningCount,
    duplicateCount,
    invalidCount,
    importableCount: dispositionSummary.willImport + dispositionSummary.willFlag,
    totalRows: results.length,
    validatedAt: new Date().toISOString(),
    dispositionSummary,
  };

  return { results, summary };
}

/**
 * Extracts normalized candidate keys from staged rows for bulk duplicate pre-fetching.
 */
export function extractDuplicateCandidates(
  rows: StagedRowInput[],
  mappingConfig: ColumnMappingConfig
): { phones: string[]; emails: string[]; externalLeadIds: string[] } {
  const phones = new Set<string>();
  const emails = new Set<string>();
  const externalLeadIds = new Set<string>();

  for (const row of rows) {
    const mapped = applyColumnMappingToRow(row.rawData, mappingConfig);
    const normPhone = normalizePhoneNumber(mapped.phone);
    if (isValidNormalizedPhone(normPhone) && normPhone) {
      phones.add(normPhone);
    }
    const normEmail = normalizeEmail(mapped.email);
    if (normEmail) {
      emails.add(normEmail);
    }
    if (mapped.externalLeadId?.trim()) {
      externalLeadIds.add(mapped.externalLeadId.trim());
    }
  }

  return {
    phones: Array.from(phones),
    emails: Array.from(emails),
    externalLeadIds: Array.from(externalLeadIds),
  };
}
