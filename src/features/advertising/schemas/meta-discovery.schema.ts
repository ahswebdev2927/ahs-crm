import { z } from "zod";

/**
 * Meta Graph API Business object (/me/businesses or nested business field).
 */
export const metaGraphBusinessSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
});

export type MetaGraphBusiness = z.infer<typeof metaGraphBusinessSchema>;

/**
 * Meta Graph API Facebook Page object (/me/accounts).
 */
export const metaGraphPageSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  category: z.string().trim().optional(),
  access_token: z.string().trim().min(1).optional(),
  tasks: z.array(z.string()).default([]),
  business: metaGraphBusinessSchema.optional(),
});

export type MetaGraphPage = z.infer<typeof metaGraphPageSchema>;

/**
 * Meta Graph API Ad Account object (/me/adaccounts).
 */
export const metaGraphAdAccountSchema = z.object({
  id: z.string().trim().min(1),
  account_id: z.string().trim().optional(),
  name: z.string().trim().optional(),
  currency: z.string().trim().optional(),
  timezone_name: z.string().trim().optional(),
  account_status: z.number().int(),
  disable_reason: z.number().int().optional(),
  user_tasks: z.array(z.string()).default([]),
  business: metaGraphBusinessSchema.optional(),
});

export type MetaGraphAdAccount = z.infer<typeof metaGraphAdAccountSchema>;

/**
 * Generic Meta Graph API cursor-paginated response wrapper.
 */
export function metaGraphPaginatedResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    data: z.array(itemSchema).default([]),
    paging: z
      .object({
        cursors: z
          .object({
            before: z.string().optional(),
            after: z.string().optional(),
          })
          .optional(),
        next: z.string().optional(),
      })
      .optional(),
  });
}

/**
 * Persisted Page webhook subscription state inside ad_platform_accounts.metadata.
 */
export const metaPageWebhookSubscriptionSchema = z.object({
  status: z.enum(["subscribed", "not_subscribed", "verification_failed", "error"]),
  subscribedFields: z.array(z.string()).default([]),
  checkedAt: z.string().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
});

export type MetaPageWebhookSubscription = z.infer<typeof metaPageWebhookSubscriptionSchema>;

/**
 * Safe non-secret asset metadata persisted in ad_platform_accounts.metadata.
 */
export const metaAssetMetadataSchema = z.object({
  category: z.string().nullable(),
  tasks: z.array(z.string()),
  accountStatus: z.number().int().nullable(),
  disableReason: z.number().int().nullable(),
  generalReady: z.boolean(),
  generalReadinessReason: z.string().nullable(),
  leadAdsEligible: z.boolean().nullable(),
  leadAdsEligibilityReason: z.string().nullable(),
  webhookSubscription: metaPageWebhookSubscriptionSchema.optional(),
});

export type MetaAssetMetadata = z.infer<typeof metaAssetMetadataSchema>;

/**
 * Payload for PUT /api/integrations/meta/assets.
 * Requires expectedRevision for optimistic concurrency control.
 */
export const saveMetaAssetsSelectionSchema = z.object({
  selectedPageIds: z.array(z.string().trim().min(1)).max(100),
  selectedAdAccountIds: z.array(z.string().trim().min(1)).max(100),
  expectedRevision: z.number().int().nonnegative(),
});

export type SaveMetaAssetsSelectionInput = z.infer<typeof saveMetaAssetsSelectionSchema>;
