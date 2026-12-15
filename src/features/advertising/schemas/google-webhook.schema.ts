import { z } from "zod";

/**
 * Parses comma-separated Google Lead Form webhook secrets from environment variables.
 * Supports GOOGLE_WEBHOOK_SECRETS (comma-separated for key rotation) with fallback to GOOGLE_WEBHOOK_SECRET.
 */
export const googleWebhookEnvSchema = z
  .object({
    GOOGLE_WEBHOOK_SECRETS: z.string().optional(),
    GOOGLE_WEBHOOK_SECRET: z.string().optional(),
  })
  .transform((env, ctx): string[] => {
    const raw =
      env.GOOGLE_WEBHOOK_SECRETS?.trim() || env.GOOGLE_WEBHOOK_SECRET?.trim() || "";
    const secrets = Array.from(
      new Set(
        raw
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      )
    );

    if (secrets.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GOOGLE_WEBHOOK_SECRETS"],
        message: "At least one Google webhook secret must be configured.",
      });
      return z.NEVER;
    }

    return secrets;
  });

const googleIdStringSchema = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val < 0 || !Number.isInteger(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Numeric identifier must be a non-negative integer.",
        });
        return z.NEVER;
      }
      return String(val);
    }
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Identifier must be a non-empty string.",
      });
      return z.NEVER;
    }
    return trimmed;
  });

/**
 * Individual field entry inside Google Ads Lead Form `user_column_data`.
 */
export const googleWebhookUserColumnSchema = z
  .object({
    column_id: z.string().trim().min(1).optional(),
    column_name: z.string().trim().optional(),
    string_value: z
      .union([z.string(), z.number(), z.boolean()])
      .transform((val) => String(val))
      .optional(),
  })
  .passthrough();

export type GoogleWebhookUserColumn = z.infer<typeof googleWebhookUserColumnSchema>;

/**
 * Inbound POST /api/webhooks/google payload from Google Ads Lead Form Assets.
 */
export const googleWebhookPayloadSchema = z
  .object({
    lead_id: z.string().trim().min(1, "lead_id is required."),
    google_key: z.string().trim().min(1, "google_key is required."),
    form_id: googleIdStringSchema,
    campaign_id: googleIdStringSchema.optional(),
    adgroup_id: googleIdStringSchema.optional(),
    creative_id: googleIdStringSchema.optional(),
    gcl_id: z.string().trim().min(1).optional(),
    api_version: z.string().trim().min(1).optional(),
    is_test: z.boolean().optional().default(false),
    user_column_data: z.array(googleWebhookUserColumnSchema).default([]),
  })
  .passthrough();

export type GoogleWebhookPayload = z.infer<typeof googleWebhookPayloadSchema>;
