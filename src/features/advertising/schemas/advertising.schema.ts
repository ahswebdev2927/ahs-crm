import { z } from "zod";

export const advertisingPlatformEnum = z.enum(["meta", "google", "csv", "excel"]);
export const connectionStatusEnum = z.enum(["connected", "disconnected", "expired", "error"]);
export const incomingLeadStatusEnum = z.enum([
  "pending",
  "processed",
  "duplicate_detected",
  "failed",
  "quarantined",
]);
export const assignmentMethodEnum = z.enum(["single", "percentage", "manual", "unassigned"]);

export const normalizedLeadSchema = z.object({
  name: z.string().trim().min(2, "Lead name must be at least 2 characters."),
  phone: z.string().trim().nullable().optional(),
  email: z.union([z.string().trim().email("Invalid email address"), z.literal("")]).nullable().optional(),
  company: z.string().trim().nullable().optional(),
  requirements: z.string().trim().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
  platform: advertisingPlatformEnum,
  externalLeadId: z.string().trim().nullable().optional(),
  campaignId: z.string().trim().nullable().optional(),
  campaignName: z.string().trim().nullable().optional(),
  adGroupId: z.string().trim().nullable().optional(),
  adGroupName: z.string().trim().nullable().optional(),
  adId: z.string().trim().nullable().optional(),
  adName: z.string().trim().nullable().optional(),
  formId: z.string().trim().nullable().optional(),
  formName: z.string().trim().nullable().optional(),
  pageId: z.string().trim().nullable().optional(),
  submittedAt: z.string().trim().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
});

export const singleAssignmentRuleSchema = z.object({
  userId: z.string().trim().min(1, "User ID is required."),
  allocatedPercentage: z.number().int().min(0).max(100),
  isActive: z.boolean().default(true),
});

export const assignmentModeEnum = z.enum(["inherit", "override"]);

export const saveCampaignAssignmentSchema = z.object({
  campaignId: z.string().trim().nullable().optional(),
  adId: z.string().trim().nullable().optional(),
  mode: assignmentModeEnum.default("override"),
  method: assignmentMethodEnum,
  rules: z.array(singleAssignmentRuleSchema).default([]),
}).superRefine((data, ctx) => {
  const hasCampaign = Boolean(data.campaignId);
  const hasAd = Boolean(data.adId);

  if (hasCampaign && hasAd) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["adId"],
      message: "Assignment rules cannot target both a campaign and an ad simultaneously.",
    });
    return;
  }

  if (data.mode === "inherit") {
    if (!hasCampaign && !hasAd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mode"],
        message: "Global default assignment rules cannot inherit from a parent.",
      });
    }
    return;
  }

  if (data.method === "percentage") {
    const activeRules = data.rules.filter((r) => r.isActive);
    if (activeRules.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rules"],
        message: "At least one active salesperson allocation rule is required for percentage distribution.",
      });
      return;
    }

    const total = activeRules.reduce((sum, r) => sum + r.allocatedPercentage, 0);
    if (total !== 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rules"],
        message: `Total percentage allocation must equal exactly 100%. Current sum: ${total}%.`,
      });
    }

    const userIds = activeRules.map((r) => r.userId);
    if (new Set(userIds).size !== userIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rules"],
        message: "Each salesperson can only have one allocation rule per target.",
      });
    }
  } else if (data.method === "single") {
    const activeRules = data.rules.filter((r) => r.isActive);
    if (activeRules.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rules"],
        message: "Single assignment method requires exactly one designated salesperson.",
      });
    }
  }
});

export const incomingLeadQuerySchema = z.object({
  platform: advertisingPlatformEnum.optional(),
  status: incomingLeadStatusEnum.optional(),
  campaignId: z.string().optional(),
  search: z.string().optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export const platformConnectionInputSchema = z.object({
  platform: z.enum(["meta", "google"]),
  name: z.string().trim().min(2, "Connection name is required."),
  accessToken: z.string().trim().min(1, "Access token is required."),
  refreshToken: z.string().trim().optional(),
  tokenExpiresAt: z.coerce.date().nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export type NormalizedLeadInput = z.infer<typeof normalizedLeadSchema>;
export type SingleAssignmentRuleInput = z.infer<typeof singleAssignmentRuleSchema>;
export type SaveCampaignAssignmentInput = z.input<typeof saveCampaignAssignmentSchema>;
export type IncomingLeadQueryInput = z.infer<typeof incomingLeadQuerySchema>;
export type PlatformConnectionInput = z.infer<typeof platformConnectionInputSchema>;
