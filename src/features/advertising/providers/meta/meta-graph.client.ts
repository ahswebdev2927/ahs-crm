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
  META_TRANSIENT_GRAPH_ERROR_CODES,
} from "../../constants/meta.constants";
import { metaGraphPaginatedResponseSchema } from "../../schemas/meta-discovery.schema";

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

export interface FetchMetaGraphOptions {
  allowRetry: boolean;
  operation: string;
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
  const maxAttempts = options.allowRetry ? 2 : 1;
  const safePath = sanitizeUrlForLog(url);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (options.body) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }

      const response = await fetch(url, {
        method: options.method,
        signal: AbortSignal.timeout(META_GRAPH_API_TIMEOUT_MS),
        headers,
        body: options.body ? options.body.toString() : undefined,
      });

      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string; code?: number; type?: string; error_subcode?: number } }
        | null;

      if (!response.ok) {
        const metaMsg = body?.error?.message ?? `HTTP ${response.status}`;
        const metaCode = body?.error?.code;

        if (metaCode === 190) {
          logger.warn(
            {
              event: "META_GRAPH_API_TOKEN_INVALID",
              operation: options.operation,
              path: safePath,
              status: response.status,
              metaCode,
            },
            `Meta access token expired or revoked during ${options.operation}`
          );
          throw new AppError(
            "Meta access token has expired or been revoked. Please reconnect.",
            401,
            "META_TOKEN_EXPIRED"
          );
        }

        if (response.status >= 500 && attempt < maxAttempts) {
          continue;
        }

        const isRateLimited =
          response.status === 429 ||
          (typeof metaCode === "number" && (metaCode === 4 || metaCode === 17 || metaCode === 32 || metaCode === 613));
        const isTransient =
          response.status >= 500 ||
          isRateLimited ||
          (typeof metaCode === "number" && META_TRANSIENT_GRAPH_ERROR_CODES.has(metaCode));

        logger.warn(
          {
            event: "META_GRAPH_API_ERROR",
            operation: options.operation,
            path: safePath,
            status: response.status,
            metaCode,
            isTransient,
          },
          `Meta Graph API error during ${options.operation}: ${metaMsg}`
        );

        const errorCode = isRateLimited
          ? "META_GRAPH_API_RATE_LIMITED"
          : isTransient
            ? "META_GRAPH_API_TRANSIENT_ERROR"
            : "META_GRAPH_API_ERROR";

        throw new AppError(
          `Meta API request failed during ${options.operation}.`,
          isRateLimited ? 429 : 502,
          errorCode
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
}

export interface FetchMetaPaginatedResult<T> {
  items: T[];
  truncated: boolean;
  pagesFetched: number;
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
  let afterCursor: string | undefined;
  let pagesFetched = 0;
  let truncated = false;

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
      break;
    }

    afterCursor = nextAfter;
  }

  return { items, truncated, pagesFetched };
}
