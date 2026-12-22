import crypto from "crypto";
import type { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { logger } from "@/lib/logger";
import { sanitizeUrlForLog } from "@/lib/api/withErrorHandling";
import {
  META_DISCOVERY_MAX_PAGES,
  META_DISCOVERY_PAGE_LIMIT,
  META_GRAPH_API_BASE_URL,
  META_GRAPH_API_TIMEOUT_MS,
  META_PERMISSION_ERROR_CODES,
  META_RATE_LIMIT_BACKOFF_MAX_MS,
  META_TRANSIENT_GRAPH_ERROR_CODES,
} from "../../constants/meta.constants";
import { metaGraphPaginatedResponseSchema } from "../../schemas/meta-discovery.schema";
import { isMetaMockModeEnabled } from "../../services/__mocks__/meta-mock-config";
import { handleMockMetaGraphRequest } from "../../services/__mocks__/meta-lead-graph.mock";

/**
 * Computes HMAC-SHA256 appsecret_proof for server-side Graph API requests.
 */
export function buildAppSecretProof(accessToken: string, appSecret: string): string {
  return crypto.createHmac("sha256", appSecret).update(accessToken, "utf8").digest("hex");
}

/**
 * Builds a versioned Meta Graph API URL with query parameters.
 */
export function buildMetaGraphUrl(
  graphApiVersion: string,
  path: string,
  params?: Record<string, string>
): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = `${META_GRAPH_API_BASE_URL}/${graphApiVersion}${normalizedPath}`;
  if (!params || Object.keys(params).length === 0) {
    return base;
  }
  const queryParams = new URLSearchParams(params);
  return `${base}?${queryParams.toString()}`;
}

export interface MetaGraphErrorDetails {
  metaCode?: number;
  metaSubcode?: number;
  retryAfterMs?: number | null;
  isRateLimited?: boolean;
  isTokenExpired?: boolean;
  isPermissionRevoked?: boolean;
}

export class MetaGraphError extends AppError {
  public readonly metaCode?: number;
  public readonly metaSubcode?: number;
  public readonly retryAfterMs?: number | null;
  public readonly isRateLimited: boolean;
  public readonly isTokenExpired: boolean;
  public readonly isPermissionRevoked: boolean;

  constructor(
    message: string,
    statusCode: number,
    errorCode: string,
    details?: MetaGraphErrorDetails
  ) {
    super(message, statusCode, errorCode);
    this.name = "MetaGraphError";
    this.metaCode = details?.metaCode;
    this.metaSubcode = details?.metaSubcode;
    this.retryAfterMs = details?.retryAfterMs ?? null;
    this.isRateLimited = Boolean(details?.isRateLimited);
    this.isTokenExpired = Boolean(details?.isTokenExpired);
    this.isPermissionRevoked = Boolean(details?.isPermissionRevoked);
  }
}

/**
 * Parses Retry-After and Meta usage headers into a bounded cooldown in milliseconds.
 */
export function parseMetaRateLimitHeaders(headers: Headers): number | null {
  const retryAfterRaw = headers.get("retry-after")?.trim();
  if (retryAfterRaw) {
    const asSeconds = Number(retryAfterRaw);
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.min(Math.max(1_000, Math.round(asSeconds * 1000)), META_RATE_LIMIT_BACKOFF_MAX_MS);
    }
    const asDateMs = Date.parse(retryAfterRaw);
    if (Number.isFinite(asDateMs)) {
      const diff = asDateMs - Date.now();
      if (diff > 0) {
        return Math.min(Math.max(1_000, diff), META_RATE_LIMIT_BACKOFF_MAX_MS);
      }
    }
  }

  const usageHeader =
    headers.get("x-business-use-case-usage") ?? headers.get("x-app-usage");
  if (usageHeader) {
    try {
      const parsed = JSON.parse(usageHeader) as Record<string, unknown>;
      const entries: Array<Record<string, unknown>> = [];
      if (typeof parsed.call_count === "number") {
        entries.push(parsed);
      } else {
        for (const value of Object.values(parsed)) {
          if (Array.isArray(value)) {
            for (const item of value) {
              if (item && typeof item === "object") {
                entries.push(item as Record<string, unknown>);
              }
            }
          }
        }
      }

      let maxRegainMinutes = 0;
      for (const entry of entries) {
        const regain = Number(entry.estimated_time_to_regain_access);
        if (Number.isFinite(regain) && regain > maxRegainMinutes) {
          maxRegainMinutes = regain;
        }
      }
      if (maxRegainMinutes > 0) {
        return Math.min(maxRegainMinutes * 60_000, META_RATE_LIMIT_BACKOFF_MAX_MS);
      }
    } catch {
      // Ignore malformed usage header
    }
  }

  return null;
}

const META_GRAPH_INLINE_RETRY_BASE_MS = 500;
const META_GRAPH_INLINE_RETRY_MAX_WAIT_MS = 5_000;

function defaultSleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeInlineRetryDelayMs(attempt: number, retryAfterMs: number | null): number | null {
  if (retryAfterMs !== null && retryAfterMs > META_GRAPH_INLINE_RETRY_MAX_WAIT_MS) {
    return null;
  }

  const rawExponential = Math.min(
    META_GRAPH_INLINE_RETRY_BASE_MS * Math.pow(2, Math.max(0, attempt - 1)),
    META_GRAPH_INLINE_RETRY_MAX_WAIT_MS
  );
  const jittered = Math.min(
    Math.round(rawExponential * (0.8 + Math.random() * 0.4)),
    META_GRAPH_INLINE_RETRY_MAX_WAIT_MS
  );

  if (retryAfterMs !== null && retryAfterMs > 0) {
    return Math.min(Math.max(jittered, retryAfterMs), META_GRAPH_INLINE_RETRY_MAX_WAIT_MS);
  }

  return Math.max(100, jittered);
}

export interface FetchMetaGraphOptions {
  allowRetry: boolean;
  operation: string;
  maxAttempts?: number;
  sleepMs?: (ms: number) => Promise<void>;
}

interface ExecuteMetaGraphOptions extends FetchMetaGraphOptions {
  method: "GET" | "POST" | "DELETE";
  body?: URLSearchParams;
}

async function executeMetaGraphRequest<T>(
  url: string,
  schema: z.ZodType<T>,
  options: ExecuteMetaGraphOptions
): Promise<T> {
  const maxAttempts = options.allowRetry ? Math.max(1, options.maxAttempts ?? 3) : 1;
  const sleep = options.sleepMs ?? defaultSleepMs;
  const safePath = sanitizeUrlForLog(url);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (options.body) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }

      const fetchInit: RequestInit = {
        method: options.method,
        signal: AbortSignal.timeout(META_GRAPH_API_TIMEOUT_MS),
        headers,
        body: options.body ? options.body.toString() : undefined,
      };

      const response = isMetaMockModeEnabled()
        ? await handleMockMetaGraphRequest(url, fetchInit)
        : await fetch(url, fetchInit);

      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string; code?: number; type?: string; error_subcode?: number } }
        | null;

      if (!response.ok) {
        const metaMsg = body?.error?.message ?? `HTTP ${response.status}`;
        const metaCode = body?.error?.code;
        const metaSubcode = body?.error?.error_subcode;
        const retryAfterMs = parseMetaRateLimitHeaders(response.headers);

        // Subcode 458 = App not installed / user removed app (permission revoked)
        if (metaCode === 190 && metaSubcode === 458) {
          logger.warn(
            {
              event: "META_GRAPH_API_PERMISSION_REVOKED",
              operation: options.operation,
              path: safePath,
              status: response.status,
              metaCode,
              metaSubcode,
            },
            `Meta app authorization removed during ${options.operation}`
          );
          throw new MetaGraphError(
            "Meta app permissions have been revoked. Please reconnect and reauthorize.",
            403,
            "META_PERMISSION_REVOKED",
            { metaCode, metaSubcode, isPermissionRevoked: true }
          );
        }

        if (metaCode === 190) {
          logger.warn(
            {
              event: "META_GRAPH_API_TOKEN_INVALID",
              operation: options.operation,
              path: safePath,
              status: response.status,
              metaCode,
              metaSubcode,
            },
            `Meta access token expired or revoked during ${options.operation}`
          );
          throw new MetaGraphError(
            "Meta access token has expired or been revoked. Please reconnect.",
            401,
            "META_TOKEN_EXPIRED",
            { metaCode, metaSubcode, isTokenExpired: true }
          );
        }

        const isPermissionError =
          typeof metaCode === "number" &&
          (META_PERMISSION_ERROR_CODES.has(metaCode) || (metaCode >= 200 && metaCode <= 299));

        if (isPermissionError) {
          logger.warn(
            {
              event: "META_GRAPH_API_PERMISSION_REVOKED",
              operation: options.operation,
              path: safePath,
              status: response.status,
              metaCode,
              metaSubcode,
            },
            `Meta permission error during ${options.operation}: ${metaMsg}`
          );
          throw new MetaGraphError(
            `Meta permission missing or revoked during ${options.operation}. Please reauthorize.`,
            403,
            "META_PERMISSION_REVOKED",
            { metaCode, metaSubcode, isPermissionRevoked: true }
          );
        }

        const isRateLimited =
          response.status === 429 ||
          (typeof metaCode === "number" &&
            (metaCode === 4 || metaCode === 17 || metaCode === 32 || metaCode === 613));
        const isTransient =
          response.status >= 500 ||
          isRateLimited ||
          (typeof metaCode === "number" && META_TRANSIENT_GRAPH_ERROR_CODES.has(metaCode));

        const isCursorInvalid =
          !isRateLimited &&
          !isTransient &&
          response.status === 400 &&
          (metaCode === 100 || metaCode === 2500) &&
          /cursor|paging|after/i.test(metaMsg);

        if (isCursorInvalid) {
          logger.warn(
            {
              event: "META_GRAPH_API_CURSOR_INVALID",
              operation: options.operation,
              path: safePath,
              status: response.status,
              metaCode,
              metaSubcode,
            },
            `Meta pagination cursor invalid or expired during ${options.operation}: ${metaMsg}`
          );
          throw new MetaGraphError(
            "Meta pagination cursor is invalid or expired.",
            400,
            "META_PAGINATION_CURSOR_INVALID",
            { metaCode, metaSubcode }
          );
        }

        if (options.allowRetry && attempt < maxAttempts && isTransient) {
          const delayMs = computeInlineRetryDelayMs(
            attempt,
            isRateLimited ? retryAfterMs : null
          );
          if (delayMs !== null) {
            logger.warn(
              {
                event: "META_GRAPH_API_RETRY",
                operation: options.operation,
                path: safePath,
                attempt,
                maxAttempts,
                status: response.status,
                metaCode,
                metaSubcode,
                isRateLimited,
                delayMs,
              },
              `Retrying transient Meta Graph API error during ${options.operation}`
            );
            await sleep(delayMs);
            continue;
          }
        }

        logger.warn(
          {
            event: "META_GRAPH_API_ERROR",
            operation: options.operation,
            path: safePath,
            status: response.status,
            metaCode,
            metaSubcode,
            isTransient,
            isRateLimited,
            retryAfterMs,
          },
          `Meta Graph API error during ${options.operation}: ${metaMsg}`
        );

        const errorCode = isRateLimited
          ? "META_GRAPH_API_RATE_LIMITED"
          : isTransient
            ? "META_GRAPH_API_TRANSIENT_ERROR"
            : "META_GRAPH_API_ERROR";

        throw new MetaGraphError(
          `Meta API request failed during ${options.operation}.`,
          isRateLimited ? 429 : 502,
          errorCode,
          { metaCode, metaSubcode, retryAfterMs, isRateLimited }
        );
      }

      const validated = schema.safeParse(body);
      if (!validated.success) {
        throw new AppError(
          `Unexpected response structure from Meta during ${options.operation}.`,
          502,
          "META_GRAPH_API_INVALID_RESPONSE"
        );
      }

      return validated.data;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      lastError = error;
      if (attempt < maxAttempts) {
        const delayMs = computeInlineRetryDelayMs(attempt, null);
        if (delayMs !== null) {
          await sleep(delayMs);
        }
        continue;
      }
    }
  }

  logger.error(
    {
      event: "META_GRAPH_API_NETWORK_ERROR",
      operation: options.operation,
      path: safePath,
      errorName: lastError instanceof Error ? lastError.name : "UnknownError",
    },
    `Network/timeout error communicating with Meta during ${options.operation}`
  );
  throw new AppError(
    `Unable to reach Meta API during ${options.operation}. Please try again.`,
    504,
    "META_GRAPH_API_TIMEOUT"
  );
}

/**
 * Executes a GET request to Meta Graph API with timeout, controlled retry,
 * token-revocation detection (code 190), and strict log sanitization.
 */
export async function fetchMetaGraphJson<T>(
  url: string,
  schema: z.ZodType<T>,
  options: FetchMetaGraphOptions
): Promise<T> {
  return executeMetaGraphRequest(url, schema, {
    ...options,
    method: "GET",
  });
}

/**
 * Executes a POST or DELETE request to Meta Graph API without blind retries.
 */
export async function mutateMetaGraphJson<T>(
  url: string,
  schema: z.ZodType<T>,
  options: {
    method: "POST" | "DELETE";
    operation: string;
    body?: URLSearchParams;
  }
): Promise<T> {
  return executeMetaGraphRequest(url, schema, {
    method: options.method,
    operation: options.operation,
    body: options.body,
    allowRetry: false,
  });
}

export interface FetchMetaPaginatedInput {
  graphApiVersion: string;
  path: string;
  accessToken: string;
  appSecret: string;
  params?: Record<string, string>;
  operation: string;
  limit?: number;
  maxPages?: number;
  afterCursor?: string;
}

export interface FetchMetaPaginatedResult<T> {
  items: T[];
  truncated: boolean;
  pagesFetched: number;
  nextCursor?: string | null;
}

/**
 * Fetches a cursor-paginated Meta Graph API edge with appsecret_proof
 * and explicit truncation detection if maxPages is reached.
 */
export async function fetchMetaGraphPaginated<T>(
  input: FetchMetaPaginatedInput,
  itemSchema: z.ZodType<T>
): Promise<FetchMetaPaginatedResult<T>> {
  const limit = input.limit ?? META_DISCOVERY_PAGE_LIMIT;
  const maxPages = input.maxPages ?? META_DISCOVERY_MAX_PAGES;
  const appSecretProof = buildAppSecretProof(input.accessToken, input.appSecret);
  const pageSchema = metaGraphPaginatedResponseSchema(itemSchema);

  const items: T[] = [];
  let afterCursor: string | undefined = input.afterCursor;
  let pagesFetched = 0;
  let truncated = false;
  let nextCursor: string | null = null;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const queryParams = new URLSearchParams({
      ...(input.params ?? {}),
      limit: String(limit),
      access_token: input.accessToken,
      appsecret_proof: appSecretProof,
    });

    if (afterCursor) {
      queryParams.set("after", afterCursor);
    }

    const normalizedPath = input.path.startsWith("/") ? input.path : `/${input.path}`;
    const url = `${META_GRAPH_API_BASE_URL}/${input.graphApiVersion}${normalizedPath}?${queryParams.toString()}`;

    const page = await fetchMetaGraphJson(url, pageSchema, {
      allowRetry: true,
      operation: input.operation,
    });

    items.push(...((page.data ?? []) as T[]));
    pagesFetched += 1;

    const nextAfter = page.paging?.cursors?.after;
    const hasMore = Boolean(page.paging?.next && nextAfter);
    if (!hasMore) {
      break;
    }

    if (pageIndex === maxPages - 1) {
      truncated = true;
      nextCursor = nextAfter ?? null;
      break;
    }

    afterCursor = nextAfter;
  }

  return { items, truncated, pagesFetched, nextCursor };
}
