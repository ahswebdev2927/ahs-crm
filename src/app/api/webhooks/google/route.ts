import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit } from "@/lib/security/rate-limit";
import {
  GOOGLE_WEBHOOK_INGEST_RATE_LIMIT,
  GOOGLE_WEBHOOK_MAX_BODY_BYTES,
} from "@/features/advertising/constants/google.constants";
import { processGoogleWebhookDelivery } from "@/features/advertising/services/google-webhook.service";

function getRequestIp(request: NextRequest): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    return forwardedFor.split(",")[0].trim() || "127.0.0.1";
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) {
    return realIp.trim() || "127.0.0.1";
  }
  return "127.0.0.1";
}

async function readRawBodyWithLimit(
  request: NextRequest,
  maxBytes: number
): Promise<Buffer> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new AppError(
        "Webhook payload exceeds maximum allowed size.",
        413,
        "PAYLOAD_TOO_LARGE"
      );
    }
  }

  if (!request.body) {
    return Buffer.alloc(0);
  }

  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError(
        "Webhook payload exceeds maximum allowed size.",
        413,
        "PAYLOAD_TOO_LARGE"
      );
    }
    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks, totalBytes);
}

/**
 * Google Ads Lead Form Webhook delivery endpoint.
 * Verifies `google_key` against configured secrets before persisting and queuing retrieval jobs.
 */
export const POST = withErrorHandling(async (request: NextRequest) => {
  const ip = getRequestIp(request);

  await checkRateLimit({
    key: GOOGLE_WEBHOOK_INGEST_RATE_LIMIT.KEY,
    identifier: ip,
    limit: GOOGLE_WEBHOOK_INGEST_RATE_LIMIT.LIMIT,
    windowMs: GOOGLE_WEBHOOK_INGEST_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await readRawBodyWithLimit(request, GOOGLE_WEBHOOK_MAX_BODY_BYTES);
  const result = await processGoogleWebhookDelivery(rawBody);

  return successResponse({
    statusCode: 200,
    message: "Google webhook processed.",
    data: result,
  });
});
