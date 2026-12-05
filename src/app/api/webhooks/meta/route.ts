import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkRateLimit } from "@/lib/security/rate-limit";
import {
  META_WEBHOOK_INGEST_RATE_LIMIT,
  META_WEBHOOK_MAX_BODY_BYTES,
  META_WEBHOOK_VERIFY_RATE_LIMIT,
} from "@/features/advertising/constants/meta.constants";
import {
  processMetaWebhookDelivery,
  verifyMetaWebhookChallenge,
} from "@/features/advertising/services/meta-webhook.service";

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

async function readRawBodyWithLimit(request: NextRequest, maxBytes: number): Promise<Buffer> {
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
 * Meta Webhook verification handshake endpoint.
 */
export const GET = withErrorHandling(async (request: NextRequest) => {
  const ip = getRequestIp(request);

  await checkRateLimit({
    key: META_WEBHOOK_VERIFY_RATE_LIMIT.KEY,
    identifier: ip,
    limit: META_WEBHOOK_VERIFY_RATE_LIMIT.LIMIT,
    windowMs: META_WEBHOOK_VERIFY_RATE_LIMIT.WINDOW_MS,
  });

  const challenge = verifyMetaWebhookChallenge(request.nextUrl.searchParams);

  return new NextResponse(challenge, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
});

/**
 * Meta Webhook event delivery endpoint.
 * Verifies X-Hub-Signature-256 against raw body bytes before parsing or persisting.
 */
export const POST = withErrorHandling(async (request: NextRequest) => {
  const ip = getRequestIp(request);

  await checkRateLimit({
    key: META_WEBHOOK_INGEST_RATE_LIMIT.KEY,
    identifier: ip,
    limit: META_WEBHOOK_INGEST_RATE_LIMIT.LIMIT,
    windowMs: META_WEBHOOK_INGEST_RATE_LIMIT.WINDOW_MS,
  });

  const rawBody = await readRawBodyWithLimit(request, META_WEBHOOK_MAX_BODY_BYTES);
  const signatureHeader = request.headers.get("x-hub-signature-256");

  const result = await processMetaWebhookDelivery(rawBody, signatureHeader);

  return successResponse({
    statusCode: 200,
    message: "Meta webhook processed.",
    data: result,
  });
});
