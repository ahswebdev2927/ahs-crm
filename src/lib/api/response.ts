import { NextResponse } from "next/server";
import { AppError } from "../errors/AppError";
import { ApiSuccessResponse, ApiErrorResponse } from "./types";

/**
 * Creates a safe relative Location redirect for validated internal paths.
 * Never derives redirect origins from Host or X-Forwarded-* headers.
 */
export function createSafeRelativeRedirect(
  targetPath: string,
  status: 302 | 303 | 307 | 308 = 307
): NextResponse {
  if (
    !targetPath ||
    !targetPath.startsWith("/") ||
    targetPath.startsWith("//") ||
    targetPath.startsWith("/\\") ||
    /[\r\n]/.test(targetPath)
  ) {
    throw new AppError("Invalid internal redirect destination.", 400, "INVALID_REDIRECT_PATH");
  }

  return new NextResponse(null, {
    status,
    headers: { Location: targetPath },
  });
}

export function successResponse<T>({
  statusCode = 200,
  message,
  data,
}: {
  statusCode?: number;
  message: string;
  data: T;
}): NextResponse<ApiSuccessResponse<T>> {
  return NextResponse.json(
    {
      status: true,
      statusCode: statusCode,
      message,
      data,
    },
    { status: statusCode }
  );
}

export function errorResponse({
  statusCode,
  message,
  errorCode,
  devMessage,
  errors,
}: {
  statusCode: number;
  message: string;
  errorCode?: string;
  devMessage?: string;
  errors?: Record<string, string[]>;
}): NextResponse<ApiErrorResponse> {
  const isProduction =
    process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

  const payload: ApiErrorResponse = {
    status: false,
    statusCode: statusCode,
    message,
    data: null,
  };

  if (errorCode) {
    payload.errorCode = errorCode;
  }

  if (errors) {
    payload.errors = errors;
  }

  if (devMessage && !isProduction) {
    payload.devMessage = devMessage;
  }

  return NextResponse.json(payload, { status: statusCode });
}
