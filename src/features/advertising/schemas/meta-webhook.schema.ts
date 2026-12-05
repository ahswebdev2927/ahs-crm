import { z } from "zod";
import { META_DEFAULT_GRAPH_API_VERSION } from "../constants/meta.constants";

/**
 * Server-side Meta Webhook environment configuration.
 * Decoupled from OAuth-only variables (redirect URI, login config ID).
 */
export const metaWebhookEnvSchema = z.object({
  META_APP_ID: z.string().trim().min(1, "META_APP_ID is required.").optional(),
  META_APP_SECRET: z.string().trim().min(1, "META_APP_SECRET is required."),
  META_WEBHOOK_VERIFY_TOKEN: z
    .string()
    .trim()
    .min(1, "META_WEBHOOK_VERIFY_TOKEN is required.")
    .optional(),
  META_GRAPH_API_VERSION: z
    .string()
    .trim()
    .regex(/^v\d+\.\d+$/, "META_GRAPH_API_VERSION must match format vXX.Y (e.g. v27.0).")
    .default(META_DEFAULT_GRAPH_API_VERSION),
});

export type MetaWebhookEnvConfig = z.infer<typeof metaWebhookEnvSchema>;

/**
 * Query parameters sent by Meta for GET /api/webhooks/meta verification handshake.
 */
export const metaWebhookVerifyQuerySchema = z.object({
  "hub.mode": z.literal("subscribe"),
  "hub.verify_token": z.string().min(1, "Verification token is required."),
  "hub.challenge": z.string().min(1, "Challenge is required.").max(512),
});

export type MetaWebhookVerifyQuery = z.infer<typeof metaWebhookVerifyQuerySchema>;

const metaIdStringSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .pipe(z.string().min(1));

/**
 * Value payload inside a Meta `leadgen` webhook change item.
 */
export const metaWebhookLeadgenValueSchema = z
  .object({
    leadgen_id: metaIdStringSchema,
    form_id: metaIdStringSchema.optional(),
    page_id: metaIdStringSchema.optional(),
    ad_id: metaIdStringSchema.optional(),
    adgroup_id: metaIdStringSchema.optional(),
    created_time: z.coerce.number().int().nonnegative().optional(),
  })
  .passthrough();

export type MetaWebhookLeadgenValue = z.infer<typeof metaWebhookLeadgenValueSchema>;

export const metaWebhookChangeSchema = z.object({
  field: z.string().trim().min(1),
  value: z.record(z.unknown()),
});

export type MetaWebhookChange = z.infer<typeof metaWebhookChangeSchema>;

export const metaWebhookEntrySchema = z.object({
  id: metaIdStringSchema,
  time: z.coerce.number().int().nonnegative().optional(),
  changes: z.array(metaWebhookChangeSchema).min(1, "Webhook entry must contain at least one change."),
});

export type MetaWebhookEntry = z.infer<typeof metaWebhookEntrySchema>;

/**
 * Top-level Meta Webhook POST payload envelope.
 */
export const metaWebhookPayloadSchema = z.object({
  object: z.string().trim().min(1),
  entry: z.array(metaWebhookEntrySchema).min(1, "Webhook payload must contain at least one entry."),
});

export type MetaWebhookPayload = z.infer<typeof metaWebhookPayloadSchema>;

/**
 * Request body for POST /api/integrations/meta/webhooks/subscriptions.
 */
export const metaPageSubscriptionActionSchema = z.object({
  pageExternalId: z.string().trim().min(1, "Facebook Page ID is required."),
  action: z.enum(["subscribe", "unsubscribe", "verify"]),
});

export type MetaPageSubscriptionActionInput = z.infer<typeof metaPageSubscriptionActionSchema>;

/**
 * Meta Graph API response for POST/DELETE /{page_id}/subscribed_apps.
 */
export const metaGraphSubscribedAppMutationSchema = z.object({
  success: z.boolean(),
});

/**
 * Meta Graph API response item for GET /{page_id}/subscribed_apps.
 */
export const metaGraphSubscribedAppItemSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().optional(),
    subscribed_fields: z.array(z.string()).default([]),
  })
  .passthrough();

export const metaGraphSubscribedAppsListSchema = z.object({
  data: z.array(metaGraphSubscribedAppItemSchema).default([]),
});

export type MetaGraphSubscribedAppsList = z.infer<typeof metaGraphSubscribedAppsListSchema>;
