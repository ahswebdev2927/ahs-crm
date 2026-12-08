import type { z } from "zod";
import {
  META_LEAD_RETRIEVAL_FIELDS,
  META_LEAD_RETRIEVAL_FORM_MAX_PAGES,
  META_LEAD_RETRIEVAL_FORM_PAGE_LIMIT,
} from "../../constants/meta.constants";
import {
  metaGraphLeadResponseSchema,
  type MetaGraphLeadResponse,
} from "../../schemas/meta-lead.schema";
import {
  buildAppSecretProof,
  buildMetaGraphUrl,
  fetchMetaGraphJson,
  fetchMetaGraphPaginated,
  type FetchMetaPaginatedResult,
} from "./meta-graph.client";

export interface FetchMetaLeadByIdParams {
  leadgenId: string;
  pageAccessToken: string;
  appSecret: string;
  graphApiVersion: string;
}

export interface FetchMetaLeadsForFormParams {
  formId: string;
  pageAccessToken: string;
  appSecret: string;
  graphApiVersion: string;
  limit?: number;
  maxPages?: number;
  untilSeconds?: number;
  afterCursor?: string;
}

const typedLeadSchema =
  metaGraphLeadResponseSchema as unknown as z.ZodType<MetaGraphLeadResponse>;

/**
 * Fetches a single Lead Ads submission from Meta Graph API (`GET /{leadgen_id}`).
 * Uses Page Access Token + appsecret_proof; never logs tokens or lead PII.
 */
export async function fetchMetaLeadById(
  params: FetchMetaLeadByIdParams
): Promise<MetaGraphLeadResponse> {
  const url = buildMetaGraphUrl(params.graphApiVersion, `/${params.leadgenId}`, {
    fields: META_LEAD_RETRIEVAL_FIELDS,
    access_token: params.pageAccessToken,
    appsecret_proof: buildAppSecretProof(params.pageAccessToken, params.appSecret),
  });

  return fetchMetaGraphJson<MetaGraphLeadResponse>(url, typedLeadSchema, {
    allowRetry: true,
    operation: "lead retrieval",
  });
}

/**
 * Fetches paginated Lead Ads submissions for a form (`GET /{form_id}/leads`).
 * Supports Phase 2.8 scheduled reconciliation and manual form backfill.
 */
export async function fetchMetaLeadsForForm(
  params: FetchMetaLeadsForFormParams
): Promise<FetchMetaPaginatedResult<MetaGraphLeadResponse>> {
  const queryParams: Record<string, string> = {
    fields: META_LEAD_RETRIEVAL_FIELDS,
  };
  if (typeof params.untilSeconds === "number" && params.untilSeconds > 0) {
    queryParams.until = String(Math.floor(params.untilSeconds));
  }

  return fetchMetaGraphPaginated<MetaGraphLeadResponse>(
    {
      graphApiVersion: params.graphApiVersion,
      path: `/${params.formId}/leads`,
      accessToken: params.pageAccessToken,
      appSecret: params.appSecret,
      params: queryParams,
      operation: "form leads retrieval",
      limit: params.limit ?? META_LEAD_RETRIEVAL_FORM_PAGE_LIMIT,
      maxPages: params.maxPages ?? META_LEAD_RETRIEVAL_FORM_MAX_PAGES,
      afterCursor: params.afterCursor,
    },
    typedLeadSchema
  );
}
