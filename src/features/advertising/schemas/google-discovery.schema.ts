import { z } from "zod";
import { GOOGLE_ADS_MAX_SELECTED_ACCOUNTS } from "../constants/google.constants";

/**
 * Normalizes a Google Ads customer identifier ("customers/123-456-7890" or "123-456-7890")
 * into a bare 10-digit string, returning null when malformed.
 */
export function normalizeGoogleCustomerId(raw: string): string | null {
  const trimmed = raw.trim();
  const withoutPrefix = trimmed.startsWith("customers/")
    ? trimmed.slice("customers/".length)
    : trimmed;
  const digitsOnly = withoutPrefix.replace(/-/g, "");
  return /^\d{10}$/.test(digitsOnly) ? digitsOnly : null;
}

/**
 * Formats a 10-digit Google Ads customer ID as XXX-XXX-XXXX for display.
 */
export function formatGoogleCustomerId(customerId: string): string {
  const normalized = normalizeGoogleCustomerId(customerId);
  if (!normalized) return customerId;
  return `${normalized.slice(0, 3)}-${normalized.slice(3, 6)}-${normalized.slice(6)}`;
}

/**
 * Zod schema validating and normalizing a 10-digit Google Ads Customer ID.
 */
export const googleCustomerIdSchema = z
  .string()
  .trim()
  .min(1, "Google Ads customer ID is required.")
  .transform((value, ctx) => {
    const normalized = normalizeGoogleCustomerId(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Google Ads customer ID must be a valid 10-digit ID.",
      });
      return z.NEVER;
    }
    return normalized;
  });

/**
 * Response schema for GET /customers:listAccessibleCustomers.
 */
export const googleListAccessibleCustomersResponseSchema = z.object({
  resourceNames: z.array(z.string().trim().min(1)).default([]),
});

export type GoogleListAccessibleCustomersResponse = z.infer<
  typeof googleListAccessibleCustomersResponseSchema
>;

/**
 * Supported Google Ads CustomerStatus enum values.
 */
export const googleCustomerStatusSchema = z.enum([
  "UNSPECIFIED",
  "UNKNOWN",
  "ENABLED",
  "CANCELED",
  "SUSPENDED",
  "CLOSED",
]);

export type GoogleCustomerStatus = z.infer<typeof googleCustomerStatusSchema>;

function normalizeGoogleCustomerStatus(raw: unknown): GoogleCustomerStatus {
  if (typeof raw !== "string") return "UNKNOWN";
  const upper = raw.trim().toUpperCase();
  const parsed = googleCustomerStatusSchema.safeParse(upper);
  return parsed.success ? parsed.data : "UNKNOWN";
}

function readSnakeOrCamel<T>(
  obj: Record<string, unknown>,
  camelKey: string,
  snakeKey: string
): T | undefined {
  if (obj[camelKey] !== undefined) return obj[camelKey] as T;
  return obj[snakeKey] as T | undefined;
}

export interface NormalizedGoogleCustomerClient {
  resourceName: string;
  id: string;
  descriptiveName: string;
  currencyCode: string;
  timeZone: string;
  level: number;
  manager: boolean;
  status: GoogleCustomerStatus;
  testAccount: boolean;
}

/**
 * Parses a single GAQL search row containing `customerClient` / `customer_client`
 * across camelCase and snake_case JSON representations.
 */
export const googleCustomerClientSearchRowSchema = z
  .object({
    customerClient: z.record(z.unknown()).optional(),
    customer_client: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleCustomerClient => {
    const raw = row.customerClient ?? row.customer_client;
    if (!raw || typeof raw !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing customerClient object in GAQL search row.",
      });
      return z.NEVER;
    }

    const clientCustomerRaw = readSnakeOrCamel<unknown>(
      raw,
      "clientCustomer",
      "client_customer"
    );
    const idRaw = readSnakeOrCamel<unknown>(raw, "id", "id");

    const normalizedId =
      (typeof idRaw === "string" || typeof idRaw === "number"
        ? normalizeGoogleCustomerId(String(idRaw))
        : null) ??
      (typeof clientCustomerRaw === "string"
        ? normalizeGoogleCustomerId(clientCustomerRaw)
        : null);

    if (!normalizedId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid or missing customer_client.id / client_customer.",
      });
      return z.NEVER;
    }

    const levelRaw = readSnakeOrCamel<unknown>(raw, "level", "level");
    const levelParsed = z.coerce.number().int().nonnegative().safeParse(levelRaw);
    if (!levelParsed.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid customer_client.level.",
      });
      return z.NEVER;
    }

    const managerRaw = readSnakeOrCamel<unknown>(raw, "manager", "manager");
    if (typeof managerRaw !== "boolean") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid customer_client.manager boolean.",
      });
      return z.NEVER;
    }

    const descriptiveRaw = readSnakeOrCamel<unknown>(
      raw,
      "descriptiveName",
      "descriptive_name"
    );
    const descriptiveName =
      typeof descriptiveRaw === "string" && descriptiveRaw.trim().length > 0
        ? descriptiveRaw.trim()
        : `Google Ads (${formatGoogleCustomerId(normalizedId)})`;

    const currencyRaw = readSnakeOrCamel<unknown>(raw, "currencyCode", "currency_code");
    const currencyCode =
      typeof currencyRaw === "string" && currencyRaw.trim().length > 0
        ? currencyRaw.trim().toUpperCase()
        : "INR";

    const timeZoneRaw = readSnakeOrCamel<unknown>(raw, "timeZone", "time_zone");
    const timeZone =
      typeof timeZoneRaw === "string" && timeZoneRaw.trim().length > 0
        ? timeZoneRaw.trim()
        : "Asia/Kolkata";

    const status = normalizeGoogleCustomerStatus(readSnakeOrCamel<unknown>(raw, "status", "status"));
    const testAccountRaw = readSnakeOrCamel<unknown>(raw, "testAccount", "test_account");

    return {
      resourceName:
        typeof clientCustomerRaw === "string" && clientCustomerRaw.trim().length > 0
          ? clientCustomerRaw.trim()
          : `customers/${normalizedId}`,
      id: normalizedId,
      descriptiveName,
      currencyCode,
      timeZone,
      level: levelParsed.data,
      manager: managerRaw,
      status,
      testAccount: Boolean(testAccountRaw),
    };
  });

export interface NormalizedGoogleCustomerProbe {
  id: string;
  descriptiveName: string;
  currencyCode: string;
  timeZone: string;
  status: GoogleCustomerStatus;
  manager: boolean;
  testAccount: boolean;
}

/**
 * Parses a single GAQL search row containing `customer` from a per-account probe.
 */
export const googleCustomerProbeRowSchema = z
  .object({
    customer: z.record(z.unknown()),
  })
  .transform((row, ctx): NormalizedGoogleCustomerProbe => {
    const raw = row.customer;
    const idRaw = raw.id;
    const normalizedId =
      typeof idRaw === "string" || typeof idRaw === "number"
        ? normalizeGoogleCustomerId(String(idRaw))
        : null;

    if (!normalizedId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid or missing customer.id in probe response.",
      });
      return z.NEVER;
    }

    const descriptiveRaw = readSnakeOrCamel<unknown>(
      raw,
      "descriptiveName",
      "descriptive_name"
    );
    const descriptiveName =
      typeof descriptiveRaw === "string" && descriptiveRaw.trim().length > 0
        ? descriptiveRaw.trim()
        : `Google Ads (${formatGoogleCustomerId(normalizedId)})`;

    const currencyRaw = readSnakeOrCamel<unknown>(raw, "currencyCode", "currency_code");
    const currencyCode =
      typeof currencyRaw === "string" && currencyRaw.trim().length > 0
        ? currencyRaw.trim().toUpperCase()
        : "INR";

    const timeZoneRaw = readSnakeOrCamel<unknown>(raw, "timeZone", "time_zone");
    const timeZone =
      typeof timeZoneRaw === "string" && timeZoneRaw.trim().length > 0
        ? timeZoneRaw.trim()
        : "Asia/Kolkata";

    const status = normalizeGoogleCustomerStatus(raw.status);
    const managerRaw = raw.manager;
    const testAccountRaw = readSnakeOrCamel<unknown>(raw, "testAccount", "test_account");

    return {
      id: normalizedId,
      descriptiveName,
      currencyCode,
      timeZone,
      status,
      manager: Boolean(managerRaw),
      testAccount: Boolean(testAccountRaw),
    };
  });

/**
 * Generic Google Ads REST /googleAds:search response wrapper.
 */
export const googleAdsSearchResponseSchema = z.object({
  results: z.array(z.record(z.unknown())).default([]),
  nextPageToken: z.string().trim().min(1).optional(),
  totalResultsCount: z.coerce.number().optional(),
});

export type GoogleAdsSearchResponse = z.infer<typeof googleAdsSearchResponseSchema>;

/**
 * Google Ads REST API error envelope schema.
 */
export const googleAdsErrorResponseSchema = z.object({
  error: z.object({
    code: z.number().optional(),
    message: z.string().optional(),
    status: z.string().optional(),
    details: z
      .array(
        z.object({
          "@type": z.string().optional(),
          errors: z
            .array(
              z.object({
                errorCode: z.record(z.string()).optional(),
                message: z.string().optional(),
              })
            )
            .optional(),
        })
      )
      .optional(),
  }),
});

/**
 * Safe non-secret metadata persisted in ad_platform_accounts.metadata for Google child accounts.
 */
export const googleAccountMetadataSchema = z.object({
  resourceName: z.string().trim().min(1),
  mccCustomerId: z.string().regex(/^\d{10}$/),
  level: z.number().int().min(1),
  manager: z.boolean(),
  accountStatus: googleCustomerStatusSchema,
  testAccount: z.boolean(),
  directAccessible: z.boolean(),
  accessibleViaMcc: z.boolean(),
  lastVerifiedAt: z.number().int().nonnegative().nullable(),
  accessibilityError: z.string().nullable().default(null),
});

export type GoogleAccountMetadata = z.infer<typeof googleAccountMetadataSchema>;

/**
 * Payload for PUT /api/integrations/google/accounts.
 */
export const saveGoogleAccountsSelectionSchema = z.object({
  selectedAccountIds: z
    .array(googleCustomerIdSchema)
    .max(GOOGLE_ADS_MAX_SELECTED_ACCOUNTS),
  expectedRevision: z.number().int().nonnegative(),
});

export type SaveGoogleAccountsSelectionInput = z.infer<
  typeof saveGoogleAccountsSelectionSchema
>;
