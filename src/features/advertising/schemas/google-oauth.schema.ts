import { z } from "zod";
import { GOOGLE_ADS_DEFAULT_API_VERSION } from "../constants/google.constants";
import { MIN_ENCRYPTION_SECRET_LENGTH } from "../utils/encryption";
import {
  platformOwnershipScopeSchema,
  type PlatformOwnershipScope,
} from "./oauth-scope.schema";

/**
 * Explicit ownership scope for Google Ads connections and OAuth state.
 * Callers must pass an explicit scope; omitted scopes must never silently default to AHS.
 */
export const googleOwnershipScopeSchema = platformOwnershipScopeSchema;
export type GoogleOwnershipScope = PlatformOwnershipScope;

const optionalTrimmedQueryString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).optional()
);

/**
 * Validates server-side Google OAuth environment variables.
 * GOOGLE_ADS_DEVELOPER_TOKEN is optional for legacy compatibility only (sunset Sept 9, 2026).
 * Never expose these values to browser bundles or logs.
 */
export const googleEnvSchema = z
  .object({
    APP_ENV: z.enum(["development", "production"]).default("development"),
    GOOGLE_CLIENT_ID: z.string().trim().min(1, "GOOGLE_CLIENT_ID is required."),
    GOOGLE_CLIENT_SECRET: z.string().trim().min(1, "GOOGLE_CLIENT_SECRET is required."),
    GOOGLE_REDIRECT_URI: z.string().trim().url("GOOGLE_REDIRECT_URI must be a valid URL."),
    GOOGLE_ADS_MCC_CUSTOMER_ID: z
      .string()
      .trim()
      .transform((value) => value.replace(/-/g, ""))
      .pipe(
        z
          .string()
          .regex(/^\d{10}$/, "GOOGLE_ADS_MCC_CUSTOMER_ID must be a 10-digit customer ID.")
      ),
    GOOGLE_ADS_DEVELOPER_TOKEN: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    GOOGLE_ADS_API_VERSION: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z
        .string()
        .trim()
        .regex(/^v\d+$/, "GOOGLE_ADS_API_VERSION must follow vXX format (e.g. v26).")
        .default(GOOGLE_ADS_DEFAULT_API_VERSION)
    ),
    GOOGLE_TOKEN_ENCRYPTION_KEY: z
      .string()
      .trim()
      .min(
        MIN_ENCRYPTION_SECRET_LENGTH,
        `GOOGLE_TOKEN_ENCRYPTION_KEY must be at least ${MIN_ENCRYPTION_SECRET_LENGTH} characters.`
      ),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" && !env.GOOGLE_REDIRECT_URI.startsWith("https://")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GOOGLE_REDIRECT_URI"],
        message: "GOOGLE_REDIRECT_URI must use HTTPS in production.",
      });
    }
  });

export type GoogleEnvConfig = z.infer<typeof googleEnvSchema>;

/**
 * Encrypted OAuth state cookie payload bound to user and ownership scope.
 */
export const googleOAuthStatePayloadSchema = z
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

export type GoogleOAuthStatePayload = z.infer<typeof googleOAuthStatePayloadSchema>;

/**
 * Query parameters received on GET /api/integrations/google/callback.
 */
export const googleOAuthCallbackQuerySchema = z.object({
  code: optionalTrimmedQueryString,
  state: optionalTrimmedQueryString,
  scope: optionalTrimmedQueryString,
  error: optionalTrimmedQueryString,
  error_description: optionalTrimmedQueryString,
});

export type GoogleOAuthCallbackQuery = z.infer<typeof googleOAuthCallbackQuerySchema>;

/**
 * Google OAuth 2.0 /token response payload (authorization_code & refresh_token grants).
 */
export const googleTokenExchangeResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive(),
  token_type: z.string().trim().min(1),
  scope: z.string().optional(),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(),
});

export type GoogleTokenExchangeResponse = z.infer<typeof googleTokenExchangeResponseSchema>;

/**
 * Google OAuth 2.0 /tokeninfo response payload.
 */
export const googleTokenInfoResponseSchema = z.object({
  azp: z.string().trim().optional(),
  aud: z.string().trim().optional(),
  sub: z.string().trim().min(1).optional(),
  scope: z.string().default(""),
  exp: z.coerce.number().int().nonnegative().optional(),
  expires_in: z.coerce.number().int().nonnegative().optional(),
  email: z.string().trim().email().optional(),
  email_verified: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
});

export type GoogleTokenInfoResponse = z.infer<typeof googleTokenInfoResponseSchema>;

/**
 * Google OAuth 2.0 error response payload.
 */
export const googleOAuthErrorResponseSchema = z.object({
  error: z.string().trim().min(1),
  error_description: z.string().trim().optional(),
});

export type GoogleOAuthErrorResponse = z.infer<typeof googleOAuthErrorResponseSchema>;

/**
 * Safe non-secret connection metadata stored in ad_platform_connections.metadata.
 */
export const googleConnectionMetadataSchema = z.object({
  ownershipType: z.enum(["ahs", "client"]),
  mccCustomerId: z.string().regex(/^\d{10}$/),
  googleUserEmail: z.string().email().nullable(),
  googleUserSubject: z.string().min(1).nullable(),
  grantedScopes: z.array(z.string()),
  tokenType: z.literal("offline_oauth2"),
  hasRefreshToken: z.boolean(),
  lastTokenRefreshAt: z.number().int().nonnegative().nullable(),
  lastHealthCheckAt: z.number().int().nonnegative().nullable(),
  mccDescriptiveName: z.string().trim().min(1).nullable().optional().default(null),
  mccVerifiedAt: z.number().int().nonnegative().nullable().optional().default(null),
  mccVerificationError: z.string().trim().min(1).nullable().optional().default(null),
  isMock: z.boolean().optional(),
});

export type GoogleConnectionMetadata = z.infer<typeof googleConnectionMetadataSchema>;

/**
 * Query parameters for GET /api/integrations/google/health.
 */
export const googleHealthQuerySchema = z
  .object({
    ownershipType: z.enum(["ahs", "client"]).default("ahs"),
    customerId: optionalTrimmedQueryString,
  })
  .superRefine((val, ctx) => {
    if (val.ownershipType === "ahs" && val.customerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerId"],
        message: "AHS-owned health query must not include customerId.",
      });
    }
    if (val.ownershipType === "client" && !val.customerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerId"],
        message: "customerId is required when ownershipType is 'client'.",
      });
    }
  });

export type GoogleHealthQuery = z.infer<typeof googleHealthQuerySchema>;
