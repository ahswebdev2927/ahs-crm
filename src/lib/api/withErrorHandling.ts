import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { AppError } from "../errors/AppError";
import { errorResponse } from "./response";
import { logger } from "../logger";

type RouteHandlerContext = {
  params: Promise<Record<string, string | string[]>>;
};

type RouteHandler = (
  request: NextRequest,
  context: RouteHandlerContext
) => Promise<NextResponse> | NextResponse;

const SENSITIVE_QUERY_PARAMS = new Set([
  "code",
  "state",
  "access_token",
  "refresh_token",
  "token",
  "id_token",
  "client_secret",
  "fb_exchange_token",
  "appsecret_proof",
  "hub.verify_token",
  "verify_token",
  "secret",
  "password",
  "api_key",
  "apikey",
  "auth",
]);

/**
 * Redacts sensitive OAuth and credential query parameters from URLs before logging.
 */
export function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const hasScheme = /^https?:\/\//i.test(rawUrl);
    const parsed = new URL(rawUrl, "http://localhost");

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "REDACTED");
      }
    }

    const search = parsed.searchParams.toString();
    const querySuffix = search ? `?${search}` : "";
    return hasScheme
      ? `${parsed.origin}${parsed.pathname}${querySuffix}`
      : `${parsed.pathname}${querySuffix}`;
  } catch {
    const basePath = rawUrl.split("?")[0] ?? rawUrl;
    return rawUrl.includes("?") ? `${basePath}?REDACTED` : basePath;
  }
}

export function withErrorHandling(handler: RouteHandler): RouteHandler {
  return async (request: NextRequest, context: RouteHandlerContext) => {
    const startTime = performance.now();
    const safeUrl = sanitizeUrlForLog(request.url);

    logger.debug(
      {
        event: "API_REQUEST_START",
        method: request.method,
        url: safeUrl,
      },
      `API request started: ${request.method} ${safeUrl}`
    );

    try {
      const response = await handler(request, context);
      const durationMs = Math.round(performance.now() - startTime);

      if (durationMs > 1000) {
        logger.warn(
          {
            event: "SLOW_API_REQUEST",
            method: request.method,
            url: safeUrl,
            statusCode: response.status,
            durationMs,
          },
          `Slow API request: ${request.method} ${safeUrl} took ${durationMs}ms (status: ${response.status})`
        );
      } else {
        logger.debug(
          {
            event: "API_REQUEST_END",
            method: request.method,
            url: safeUrl,
            statusCode: response.status,
            durationMs,
          },
          `API request completed: ${request.method} ${safeUrl} (${response.status}) in ${durationMs}ms`
        );
      }

      return response;
    } catch (error) {
      // 1. Handle AppError (anticipated domain-level errors)
      if (error instanceof AppError) {
        if (error.statusCode >= 500) {
          logger.error(
            {
              event: "APP_ERROR_SERVER",
              statusCode: error.statusCode,
              errorCode: error.errorCode,
              url: safeUrl,
              method: request.method,
              stack: error.stack,
            },
            `Server AppError (${error.statusCode}): ${error.message}`
          );
        } else {
          logger.warn(
            {
              event: "APP_ERROR_CLIENT",
              statusCode: error.statusCode,
              errorCode: error.errorCode,
              url: safeUrl,
              method: request.method,
            },
            `Client AppError (${error.statusCode}): ${error.message}`
          );
        }

        return errorResponse({
          statusCode: error.statusCode,
          message: error.message,
          errorCode: error.errorCode,
          devMessage: error.devMessage || error.stack,
          errors: error.validationErrors,
        });
      }

      // 2. Handle Zod validation errors
      if (error instanceof ZodError) {
        const fieldErrors: Record<string, string[]> = {};
        error.errors.forEach((err) => {
          const path = err.path.join(".");
          if (!fieldErrors[path]) {
            fieldErrors[path] = [];
          }
          fieldErrors[path].push(err.message);
        });

        logger.warn(
          {
            event: "VALIDATION_FAILURE",
            url: safeUrl,
            method: request.method,
            errors: fieldErrors,
          },
          `Validation failed for ${request.method} ${safeUrl}`
        );

        return errorResponse({
          statusCode: 400,
          message: "Validation failed",
          errorCode: "VALIDATION_ERROR",
          errors: fieldErrors,
          devMessage: error.message,
        });
      }

      // 3. Handle unexpected errors (500 Internal Server Error)
      const errMessage = error instanceof Error ? error.message : "Unknown error";
      const errStack = error instanceof Error ? error.stack : undefined;
      const errorObj = error as { cause?: { message?: string } | string } | undefined;
      const errCause =
        typeof errorObj?.cause === "object"
          ? errorObj.cause?.message
          : typeof errorObj?.cause === "string"
          ? errorObj.cause
          : undefined;

      logger.error(
        {
          event: "UNEXPECTED_EXCEPTION",
          url: safeUrl,
          method: request.method,
          errorMessage: errMessage,
          errorCause: errCause,
          stack: errStack,
        },
        `Unexpected exception handling ${request.method} ${safeUrl}: ${errMessage}${
          errCause ? ` | Cause: ${errCause}` : ""
        }`
      );

      return errorResponse({
        statusCode: 500,
        message: "Something went wrong",
        errorCode: "INTERNAL_SERVER_ERROR",
        devMessage: errCause ? `${errMessage} (Cause: ${errCause})` : errMessage,
      });
    }
  };
}

