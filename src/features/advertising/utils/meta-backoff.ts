import { SYNC_JOB_CONFIG } from "../constants";
import {
  META_RATE_LIMIT_BACKOFF_BASE_MS,
  META_RATE_LIMIT_BACKOFF_MAX_MS,
  META_TRANSIENT_BACKOFF_MAX_MS,
} from "../constants/meta.constants";

export interface ComputeMetaBackoffParams {
  retryCount: number;
  isRateLimited?: boolean;
  retryAfterMs?: number | null;
  jitterRatio?: number;
}

/**
 * Computes jittered exponential backoff in milliseconds.
 * Rate-limited requests use a longer base & 30m cap and honor Meta's Retry-After guidance.
 */
export function computeMetaRetryBackoffMs(params: ComputeMetaBackoffParams): number {
  const attempt = Math.max(0, Math.floor(params.retryCount));
  const maxMs = params.isRateLimited
    ? META_RATE_LIMIT_BACKOFF_MAX_MS
    : META_TRANSIENT_BACKOFF_MAX_MS;
  const baseMs = params.isRateLimited
    ? META_RATE_LIMIT_BACKOFF_BASE_MS
    : SYNC_JOB_CONFIG.BACKOFF_BASE_MS;

  const rawExponential = Math.min(baseMs * Math.pow(2, attempt), maxMs);
  const jitterFactor =
    params.jitterRatio !== undefined
      ? params.jitterRatio
      : 0.8 + Math.random() * 0.4; // +/-20% jitter
  const jittered = Math.min(Math.round(rawExponential * jitterFactor), maxMs);

  if (params.isRateLimited && typeof params.retryAfterMs === "number" && params.retryAfterMs > 0) {
    return Math.min(Math.max(jittered, params.retryAfterMs), META_RATE_LIMIT_BACKOFF_MAX_MS);
  }

  return Math.max(1_000, jittered);
}
