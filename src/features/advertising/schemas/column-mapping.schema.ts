import { z } from "zod";

export const MAPPABLE_CRM_FIELDS = [
  "name",
  "firstName",
  "lastName",
  "phone",
  "email",
  "company",
  "city",
  "state",
  "address",
  "requirements",
  "notes",
  "campaignName",
  "source",
  "externalLeadId",
  "priority",
] as const;

export type MappableCrmField = (typeof MAPPABLE_CRM_FIELDS)[number];

export const mappableCrmFieldEnum = z.enum(MAPPABLE_CRM_FIELDS);

export const columnMappingConfigSchema = z
  .object({
    /** Maps source spreadsheet header name -> target CRM field */
    mappings: z.record(z.string().min(1), mappableCrmFieldEnum),
    /** Optional batch-level defaults when column is unmapped or cell is empty */
    defaults: z
      .object({
        campaignName: z.string().trim().max(150).optional(),
        sourceDetails: z.string().trim().max(150).optional(),
      })
      .optional(),
  })
  .superRefine((data, ctx) => {
    const assignedTargets = Object.values(data.mappings);

    // 1. Enforce 1:1 cardinality per target CRM field
    const seen = new Set<MappableCrmField>();
    for (const target of assignedTargets) {
      if (seen.has(target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["mappings"],
          message: `CRM field "${target}" cannot be mapped to multiple spreadsheet columns.`,
        });
      }
      seen.add(target);
    }

    // 2. Enforce required Name (either `name` OR `firstName`)
    if (!seen.has("name") && !seen.has("firstName")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mappings"],
        message: "Required field missing: map either Full Name or First Name.",
      });
    }

    // 3. Enforce required Phone
    if (!seen.has("phone")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mappings"],
        message: "Required field missing: map a column to Phone.",
      });
    }
  });

export type ColumnMappingConfig = z.infer<typeof columnMappingConfigSchema>;
