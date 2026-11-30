import {
  importRulesSchema,
  type DispositionSummary,
  type ImportRulesConfig,
  type RowDisposition,
  type RowValidationIssue,
  type RowValidationStatus,
} from "../schemas/import-preview.schema";

export const DEFAULT_IMPORT_RULES: ImportRulesConfig = {
  repeatedExternalIdAction: "skip",
  inFileDuplicateAction: "skip",
  possibleDuplicateAction: "flag_and_log_activity",
  nonCriticalValidationAction: "allow",
  overwriteExistingLeads: false,
};

/**
 * Safely parses persisted import rules JSON, falling back to DEFAULT_IMPORT_RULES.
 */
export function parseImportRules(
  rawJson: string | null | undefined
): ImportRulesConfig {
  if (!rawJson) return { ...DEFAULT_IMPORT_RULES };
  try {
    const parsed = JSON.parse(rawJson);
    const result = importRulesSchema.safeParse(parsed);
    if (result.success) return result.data;
    return { ...DEFAULT_IMPORT_RULES };
  } catch {
    return { ...DEFAULT_IMPORT_RULES };
  }
}

/**
 * Resolves the import disposition for a single validated row given the batch's import rules.
 *
 * Precedence:
 * 1. `invalid` -> `reject`
 * 2. `duplicate` with hard duplicate (`in_file` or `incoming_lead`) -> `skip`
 * 3. `duplicate` with CRM contact match (`crm_lead`) -> `flag` (if `flag_and_log_activity`) or `skip`
 * 4. `valid` or `warning` -> `import`
 */
export function resolveRowDisposition(
  validationStatus: RowValidationStatus | null,
  issues: RowValidationIssue[],
  rules: ImportRulesConfig
): RowDisposition {
  if (validationStatus === "invalid") {
    return "reject";
  }

  if (validationStatus === "duplicate") {
    const hasHardDuplicate = issues.some(
      (issue) =>
        issue.severity === "duplicate" &&
        (issue.metadata?.duplicateSource === "in_file" ||
          issue.metadata?.duplicateSource === "incoming_lead")
    );

    if (hasHardDuplicate) {
      return "skip";
    }

    const hasCrmMatch = issues.some(
      (issue) =>
        issue.severity === "duplicate" &&
        issue.metadata?.duplicateSource === "crm_lead"
    );

    if (hasCrmMatch) {
      return rules.possibleDuplicateAction === "flag_and_log_activity"
        ? "flag"
        : "skip";
    }

    return "skip";
  }

  if (validationStatus === "warning") {
    return rules.nonCriticalValidationAction === "reject" ? "reject" : "import";
  }

  if (validationStatus === "valid") {
    return "import";
  }

  return "reject";
}

/**
 * Computes the 4-way disposition counts across all rows in a batch.
 */
export function computeDispositionSummary(
  dispositions: RowDisposition[]
): DispositionSummary {
  let willImport = 0;
  let willSkip = 0;
  let willFlag = 0;
  let willReject = 0;

  for (const d of dispositions) {
    if (d === "import") willImport++;
    else if (d === "skip") willSkip++;
    else if (d === "flag") willFlag++;
    else willReject++;
  }

  return {
    willImport,
    willSkip,
    willFlag,
    willReject,
  };
}
