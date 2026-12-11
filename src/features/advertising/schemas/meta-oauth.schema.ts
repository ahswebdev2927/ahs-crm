import { z } from "zod";
import { META_DEFAULT_GRAPH_API_VERSION } from "../constants/meta.constants";

/**
 * Explicit ownership scope for Meta connections and OAuth state.
 * Callers must pass an explicit scope; omitted scopes must never silently default to AHS.
 */
export const metaOwnershipScopeSchema = z.discriminatedUnion("ownershipType", [
  z.object({
    ownershipType: z.literal("ahs"),
    customerId: z.null(),
  }),
  z.object({
    ownershipType: z.literal("client"),
    customerId: z.string().trim().min(1, "Customer ID is required for client-owned connections."),
  }),
]);

export type MetaOwnershipScope = z.infer<typeof metaOwnershipScopeSchema>;

/**
 * Validates server-side Meta OAuth environment variables.
 * Never expose these values to browser bundles or logs.
 */
export const metaEnvSchema = z
  .object({
    APP_ENV: z.enum(["development", "production"]).default("development"),
    META_APP_ID: z.string().trim().min(1, "META_APP_ID is required."),
    META_APP_SECRET: z.string().trim().min(1, "META_APP_SECRET is required."),
    META_GRAPH_API_VERSION: z
      .string()
      .trim()
      .regex(/^v\d+\.\d+$/, "META_GRAPH_API_VERSION must match format vXX.Y (e.g. v27.0).")
      .default(META_DEFAULT_GRAPH_API_VERSION),
    META_REDIRECT_URI: z.string().trim().url("META_REDIRECT_URI must be a valid URL."),
    META_LOGIN_FOR_BUSINESS_CONFIG_ID: z
      .string()
      .trim()
      .min(1, "META_LOGIN_FOR_BUSINESS_CONFIG_ID is required."),
    META_WEBHOOK_VERIFY_TOKEN: z.string().trim().min(1).optional(),
    ENCRYPTION_KEY: z
      .string()
      .trim()
      .min(32, "ENCRYPTION_KEY must be at least 32 characters."),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" && !env.META_REDIRECT_URI.startsWith("https://")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["META_REDIRECT_URI"],
        message: "META_REDIRECT_URI must use HTTPS in production.",
      });
    }
  });

export type MetaEnvConfig = z.infer<typeof metaEnvSchema>;

/**
 * Encrypted OAuth state cookie payload bound to user and ownership scope.
 */
export const metaOAuthStatePayloadSchema = z
  .object({
    state: z.string().min(64, "OAuth state nonce must be at least 64 hex characters."),
    userId: z.string().trim().min(1),
    ownershipType: z.enum(["ahs", "client"]),
    customerId: z.string().trim().min(1).nullable(),
    expiresAt: z.number().int().positive(),
  })
  .superRefine((payload, ctx) => {
    if (payload.ownershipType === "ahs" && payload.customerId !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerId"],
        message: "AHS-owned OAuth state must have customerId = null.",
      });
    }
    if (payload.ownershipType === "client" && payload.customerId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerId"],
        message: "Client-owned OAuth state requires a non-null customerId.",
      });
    }
  });

export type MetaOAuthStatePayload = z.infer<typeof metaOAuthStatePayloadSchema>;

/**
 * Query parameters received on GET /api/integrations/meta/callback.
 */
export const metaOAuthCallbackQuerySchema = z.object({
  code: z.string().trim().min(1).optional(),
  state: z.string().trim().min(1).optional(),
  error: z.string().trim().optional(),
  error_reason: z.string().trim().optional(),
  error_description: z.string().trim().optional(),
});

export type MetaOAuthCallbackQuery = z.infer<typeof metaOAuthCallbackQuerySchema>;

/**
 * Meta Graph API /oauth/access_token response payload.
 */
export const metaTokenExchangeResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().int().nonnegative().optional(),
});

export type MetaTokenExchangeResponse = z.infer<typeof metaTokenExchangeResponseSchema>;

/**
 * Meta Graph API /debug_token response payload.
 */
export const metaDebugTokenResponseSchema = z.object({
  data: z.object({
    app_id: z.string().min(1),
    type: z.string().optional(),
    application: z.string().optional(),
    data_access_expires_at: z.number().int().nonnegative().optional(),
    expires_at: z.number().int().nonnegative().optional(),
    is_valid: z.boolean(),
    scopes: z.array(z.string()).default([]),
    user_id: z.string().optional(),
  }),
});

export type MetaDebugTokenResponse = z.infer<typeof metaDebugTokenResponseSchema>;

/**
 * Meta Graph API /me?fields=id,name response payload.
 */
export const metaUserProfileSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
});

export type MetaUserProfile = z.infer<typeof metaUserProfileSchema>;

/**
 * Safe non-secret connection metadata stored in ad_platform_connections.metadata.
 */
export const metaConnectionMetadataSchema = z.object({
  ownershipType: z.enum(["ahs", "client"]),
  metaUserId: z.string().trim().min(1),
  metaUserName: z.string().trim().min(1),
  grantedScopes: z.array(z.string()),
  dataAccessExpiresAt: z.number().int().nonnegative().nullable(),
  tokenType: z.literal("long_lived_user"),
  isMock: z.boolean().optional(),
});

export type MetaConnectionMetadata = z.infer<typeof metaConnectionMetadataSchema>;
