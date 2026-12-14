import { z } from "zod";

function readSnakeOrCamel<T>(
  obj: Record<string, unknown>,
  camelKey: string,
  snakeKey: string
): T | undefined {
  if (obj[camelKey] !== undefined) return obj[camelKey] as T;
  return obj[snakeKey] as T | undefined;
}

function readOptionalTrimmedString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseNonNegativeInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * Extracts a numeric Google Ads resource ID from either a plain ID ("12345")
 * or a resource path ("customers/1234567890/campaigns/12345").
 */
export function extractGoogleNumericId(raw: unknown): string | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/\/(\d+)$/);
  return match ? match[1] : null;
}

/**
 * Converts Google Ads micros (1,000,000 micros = 1 currency unit) to integer paise
 * ONLY when the child account currency is INR. Returns null for non-INR accounts
 * or missing/invalid micros so foreign currency amounts are never labeled as INR.
 */
export function convertMicrosToPaiseIfInr(
  amountMicros: number | null,
  currencyCode: string
): number | null {
  if (amountMicros === null || !Number.isFinite(amountMicros) || amountMicros < 0) {
    return null;
  }
  if (currencyCode.trim().toUpperCase() !== "INR") {
    return null;
  }
  return Math.round(amountMicros / 10_000);
}

/**
 * Parses Google Ads date/time values ("YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD", or ISO-8601)
 * deterministically into UTC Date instances.
 */
export function parseGoogleDateTime(raw: unknown): Date | null {
  const str = readOptionalTrimmedString(raw);
  if (!str) return null;

  let candidate = str;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    candidate = `${str}T00:00:00Z`;
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
    candidate = `${str.replace(" ", "T")}Z`;
  }

  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatGoogleEnumLabel(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Derives a deterministic, non-empty CRM display name for a Google Ad,
 * handling Responsive Search Ads and other ad types where ad.name is omitted.
 */
export function deriveGoogleAdName(input: {
  explicitName?: string | null;
  adType?: string | null;
  headlines?: string[];
  adId: string;
}): string {
  const explicit = readOptionalTrimmedString(input.explicitName);
  if (explicit) return explicit;

  const firstHeadline = (input.headlines ?? [])
    .map((h) => readOptionalTrimmedString(h))
    .find((h): h is string => h !== null);
  if (firstHeadline) return firstHeadline;

  const adType = readOptionalTrimmedString(input.adType);
  if (adType && adType !== "UNKNOWN" && adType !== "UNSPECIFIED") {
    return `${formatGoogleEnumLabel(adType)} #${input.adId}`;
  }

  return `Google Ad #${input.adId}`;
}

export interface NormalizedGoogleCampaign {
  id: string;
  resourceName: string;
  name: string;
  status: string;
  primaryStatus: string | null;
  advertisingChannelType: string | null;
  advertisingChannelSubType: string | null;
  startTime: Date | null;
  stopTime: Date | null;
  budgetId: string | null;
  budgetResourceName: string | null;
  amountMicros: number | null;
  totalAmountMicros: number | null;
  budgetPeriod: string | null;
}

export const googleCampaignSearchRowSchema = z
  .object({
    campaign: z.record(z.unknown()),
    campaignBudget: z.record(z.unknown()).optional(),
    campaign_budget: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleCampaign => {
    const c = row.campaign;
    const resourceName =
      readOptionalTrimmedString(readSnakeOrCamel(c, "resourceName", "resource_name")) ?? "";
    const id = extractGoogleNumericId(c.id) ?? extractGoogleNumericId(resourceName);

    if (!id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing or invalid campaign.id in GAQL campaign row.",
      });
      return z.NEVER;
    }

    const name = readOptionalTrimmedString(c.name) ?? `Google Campaign #${id}`;
    const status = (readOptionalTrimmedString(c.status) ?? "UNKNOWN").toUpperCase();
    const primaryStatus = readOptionalTrimmedString(
      readSnakeOrCamel(c, "primaryStatus", "primary_status")
    );
    const advertisingChannelType = readOptionalTrimmedString(
      readSnakeOrCamel(c, "advertisingChannelType", "advertising_channel_type")
    );
    const advertisingChannelSubType = readOptionalTrimmedString(
      readSnakeOrCamel(c, "advertisingChannelSubType", "advertising_channel_sub_type")
    );
    const startTime = parseGoogleDateTime(
      readSnakeOrCamel(c, "startDateTime", "start_date_time") ??
        readSnakeOrCamel(c, "startDate", "start_date")
    );
    const stopTime = parseGoogleDateTime(
      readSnakeOrCamel(c, "endDateTime", "end_date_time") ??
        readSnakeOrCamel(c, "endDate", "end_date")
    );

    const budget = row.campaignBudget ?? row.campaign_budget;
    const budgetResourceName = budget
      ? readOptionalTrimmedString(readSnakeOrCamel(budget, "resourceName", "resource_name"))
      : null;
    const budgetId = budget
      ? extractGoogleNumericId(budget.id) ?? extractGoogleNumericId(budgetResourceName)
      : null;
    const amountMicros = budget
      ? parseNonNegativeInt(readSnakeOrCamel(budget, "amountMicros", "amount_micros"))
      : null;
    const totalAmountMicros = budget
      ? parseNonNegativeInt(readSnakeOrCamel(budget, "totalAmountMicros", "total_amount_micros"))
      : null;
    const budgetPeriod = budget ? readOptionalTrimmedString(budget.period) : null;

    return {
      id,
      resourceName: resourceName || `customers/0/campaigns/${id}`,
      name,
      status,
      primaryStatus: primaryStatus ? primaryStatus.toUpperCase() : null,
      advertisingChannelType: advertisingChannelType
        ? advertisingChannelType.toUpperCase()
        : null,
      advertisingChannelSubType: advertisingChannelSubType
        ? advertisingChannelSubType.toUpperCase()
        : null,
      startTime,
      stopTime,
      budgetId,
      budgetResourceName,
      amountMicros,
      totalAmountMicros,
      budgetPeriod: budgetPeriod ? budgetPeriod.toUpperCase() : null,
    };
  });

export interface NormalizedGoogleAdGroup {
  id: string;
  resourceName: string;
  campaignId: string;
  campaignResourceName: string | null;
  name: string;
  status: string;
  primaryStatus: string | null;
  type: string | null;
}

export const googleAdGroupSearchRowSchema = z
  .object({
    adGroup: z.record(z.unknown()).optional(),
    ad_group: z.record(z.unknown()).optional(),
    campaign: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleAdGroup => {
    const ag = row.adGroup ?? row.ad_group;
    if (!ag || typeof ag !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing adGroup object in GAQL ad_group row.",
      });
      return z.NEVER;
    }

    const resourceName =
      readOptionalTrimmedString(readSnakeOrCamel(ag, "resourceName", "resource_name")) ?? "";
    const id = extractGoogleNumericId(ag.id) ?? extractGoogleNumericId(resourceName);

    const campaignObj = row.campaign ?? {};
    const campaignResourceName = readOptionalTrimmedString(
      readSnakeOrCamel(campaignObj, "resourceName", "resource_name") ?? ag.campaign
    );
    const campaignId =
      extractGoogleNumericId(campaignObj.id) ?? extractGoogleNumericId(campaignResourceName);

    if (!id || !campaignId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing ad_group.id or campaign.id in GAQL ad_group row.",
      });
      return z.NEVER;
    }

    const name = readOptionalTrimmedString(ag.name) ?? `Ad Group #${id}`;
    const status = (readOptionalTrimmedString(ag.status) ?? "UNKNOWN").toUpperCase();
    const primaryStatus = readOptionalTrimmedString(
      readSnakeOrCamel(ag, "primaryStatus", "primary_status")
    );
    const type = readOptionalTrimmedString(ag.type);

    return {
      id,
      resourceName: resourceName || `customers/0/adGroups/${id}`,
      campaignId,
      campaignResourceName,
      name,
      status,
      primaryStatus: primaryStatus ? primaryStatus.toUpperCase() : null,
      type: type ? type.toUpperCase() : null,
    };
  });

export interface NormalizedGoogleAd {
  id: string;
  adGroupId: string;
  adGroupResourceName: string | null;
  campaignId: string | null;
  adGroupAdResourceName: string;
  adResourceName: string | null;
  name: string;
  explicitName: string | null;
  status: string;
  primaryStatus: string | null;
  adType: string | null;
  finalUrls: string[];
}

function extractHeadlinesFromAd(adObj: Record<string, unknown>): string[] {
  const rsa = readSnakeOrCamel<unknown>(
    adObj,
    "responsiveSearchAd",
    "responsive_search_ad"
  );
  if (!rsa || typeof rsa !== "object") return [];
  const rawHeadlines = (rsa as Record<string, unknown>).headlines;
  if (!Array.isArray(rawHeadlines)) return [];

  const headlines: string[] = [];
  for (const item of rawHeadlines) {
    if (item && typeof item === "object") {
      const text = readOptionalTrimmedString((item as Record<string, unknown>).text);
      if (text) headlines.push(text);
    }
  }
  return headlines;
}

export const googleAdGroupAdSearchRowSchema = z
  .object({
    adGroupAd: z.record(z.unknown()).optional(),
    ad_group_ad: z.record(z.unknown()).optional(),
    adGroup: z.record(z.unknown()).optional(),
    ad_group: z.record(z.unknown()).optional(),
    campaign: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleAd => {
    const aga = row.adGroupAd ?? row.ad_group_ad;
    const adGroupObj = row.adGroup ?? row.ad_group ?? {};
    if (!aga || typeof aga !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing adGroupAd object in GAQL ad_group_ad row.",
      });
      return z.NEVER;
    }

    const adObjRaw = aga.ad;
    if (!adObjRaw || typeof adObjRaw !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing adGroupAd.ad object in GAQL ad_group_ad row.",
      });
      return z.NEVER;
    }
    const adObj = adObjRaw as Record<string, unknown>;

    const adGroupAdResourceName =
      readOptionalTrimmedString(readSnakeOrCamel(aga, "resourceName", "resource_name")) ?? "";
    const adResourceName = readOptionalTrimmedString(
      readSnakeOrCamel(adObj, "resourceName", "resource_name")
    );
    const id = extractGoogleNumericId(adObj.id) ?? extractGoogleNumericId(adResourceName);

    const adGroupResourceName = readOptionalTrimmedString(
      readSnakeOrCamel(adGroupObj, "resourceName", "resource_name") ??
        readSnakeOrCamel(aga, "adGroup", "ad_group")
    );
    const adGroupId =
      extractGoogleNumericId(adGroupObj.id) ?? extractGoogleNumericId(adGroupResourceName);

    const campaignObj = row.campaign ?? {};
    const campaignId = extractGoogleNumericId(campaignObj.id);

    if (!id || !adGroupId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing ad.id or ad_group.id in GAQL ad_group_ad row.",
      });
      return z.NEVER;
    }

    const explicitName = readOptionalTrimmedString(adObj.name);
    const adType = readOptionalTrimmedString(adObj.type);
    const headlines = extractHeadlinesFromAd(adObj);
    const name = deriveGoogleAdName({
      explicitName,
      adType,
      headlines,
      adId: id,
    });

    const status = (readOptionalTrimmedString(aga.status) ?? "UNKNOWN").toUpperCase();
    const primaryStatus = readOptionalTrimmedString(
      readSnakeOrCamel(aga, "primaryStatus", "primary_status")
    );

    const finalUrlsRaw = readSnakeOrCamel<unknown>(adObj, "finalUrls", "final_urls");
    const finalUrls = Array.isArray(finalUrlsRaw)
      ? finalUrlsRaw
          .map((u) => readOptionalTrimmedString(u))
          .filter((u): u is string => u !== null)
      : [];

    return {
      id,
      adGroupId,
      adGroupResourceName,
      campaignId,
      adGroupAdResourceName: adGroupAdResourceName || `customers/0/adGroupAds/${adGroupId}~${id}`,
      adResourceName,
      name,
      explicitName,
      status,
      primaryStatus: primaryStatus ? primaryStatus.toUpperCase() : null,
      adType: adType ? adType.toUpperCase() : null,
      finalUrls,
    };
  });

export interface SanitizedGoogleDeliveryMethod {
  type: string;
  hasWebhook: boolean;
  webhookHost: string | null;
}

export interface NormalizedGoogleLeadFormAsset {
  id: string;
  resourceName: string;
  name: string;
  businessName: string | null;
  headline: string | null;
  description: string | null;
  callToActionType: string | null;
  callToActionDescription: string | null;
  privacyPolicyUrl: string | null;
  postSubmitHeadline: string | null;
  postSubmitDescription: string | null;
  fields: Array<{ inputType: string }>;
  customQuestions: Array<{ questionText: string }>;
  deliveryMethods: SanitizedGoogleDeliveryMethod[];
}

function sanitizeDeliveryMethods(raw: unknown): SanitizedGoogleDeliveryMethod[] {
  if (!Array.isArray(raw)) return [];
  const methods: SanitizedGoogleDeliveryMethod[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const webhookObj = obj.webhook;

    if (webhookObj && typeof webhookObj === "object") {
      const urlRaw = readOptionalTrimmedString(
        readSnakeOrCamel(webhookObj as Record<string, unknown>, "advertiserWebhookUrl", "advertiser_webhook_url")
      );
      let webhookHost: string | null = null;
      if (urlRaw) {
        try {
          webhookHost = new URL(urlRaw).host || null;
        } catch {
          webhookHost = null;
        }
      }
      // Deliberately omit webhook.googleSecret / google_secret and full URLs with tokens.
      methods.push({
        type: "WEBHOOK",
        hasWebhook: true,
        webhookHost,
      });
      continue;
    }

    const keys = Object.keys(obj);
    const typeLabel = keys.length > 0 ? keys[0].toUpperCase() : "UNKNOWN";
    methods.push({
      type: typeLabel,
      hasWebhook: false,
      webhookHost: null,
    });
  }

  return methods;
}

export const googleLeadFormAssetSearchRowSchema = z
  .object({
    asset: z.record(z.unknown()),
  })
  .transform((row, ctx): NormalizedGoogleLeadFormAsset => {
    const asset = row.asset;
    const resourceName =
      readOptionalTrimmedString(readSnakeOrCamel(asset, "resourceName", "resource_name")) ?? "";
    const id = extractGoogleNumericId(asset.id) ?? extractGoogleNumericId(resourceName);

    if (!id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing or invalid asset.id in GAQL lead form asset row.",
      });
      return z.NEVER;
    }

    const leadFormRaw = readSnakeOrCamel<unknown>(asset, "leadFormAsset", "lead_form_asset");
    const lf =
      leadFormRaw && typeof leadFormRaw === "object"
        ? (leadFormRaw as Record<string, unknown>)
        : {};

    const businessName = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "businessName", "business_name")
    );
    const headline = readOptionalTrimmedString(lf.headline);
    const description = readOptionalTrimmedString(lf.description);
    const callToActionType = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "callToActionType", "call_to_action_type")
    );
    const callToActionDescription = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "callToActionDescription", "call_to_action_description")
    );
    const privacyPolicyUrl = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "privacyPolicyUrl", "privacy_policy_url")
    );
    const postSubmitHeadline = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "postSubmitHeadline", "post_submit_headline")
    );
    const postSubmitDescription = readOptionalTrimmedString(
      readSnakeOrCamel(lf, "postSubmitDescription", "post_submit_description")
    );

    const fieldsRaw = lf.fields;
    const fields: Array<{ inputType: string }> = [];
    if (Array.isArray(fieldsRaw)) {
      for (const f of fieldsRaw) {
        if (!f || typeof f !== "object") continue;
        const inputType = readOptionalTrimmedString(
          readSnakeOrCamel(f as Record<string, unknown>, "inputType", "input_type")
        );
        if (inputType) {
          fields.push({ inputType: inputType.toUpperCase() });
        }
      }
    }

    const customRaw = readSnakeOrCamel<unknown>(
      lf,
      "customQuestionFields",
      "custom_question_fields"
    );
    const customQuestions: Array<{ questionText: string }> = [];
    if (Array.isArray(customRaw)) {
      for (const q of customRaw) {
        if (!q || typeof q !== "object") continue;
        const text = readOptionalTrimmedString(
          readSnakeOrCamel(
            q as Record<string, unknown>,
            "customQuestionText",
            "custom_question_text"
          )
        );
        if (text) {
          customQuestions.push({ questionText: text });
        }
      }
    }

    const deliveryMethods = sanitizeDeliveryMethods(
      readSnakeOrCamel(lf, "deliveryMethods", "delivery_methods")
    );

    const name =
      readOptionalTrimmedString(asset.name) ??
      headline ??
      businessName ??
      `Lead Form #${id}`;

    return {
      id,
      resourceName: resourceName || `customers/0/assets/${id}`,
      name,
      businessName,
      headline,
      description,
      callToActionType: callToActionType ? callToActionType.toUpperCase() : null,
      callToActionDescription,
      privacyPolicyUrl,
      postSubmitHeadline,
      postSubmitDescription,
      fields,
      customQuestions,
      deliveryMethods,
    };
  });

export interface NormalizedGoogleCampaignLeadFormLink {
  resourceName: string;
  campaignId: string;
  assetId: string;
  status: string;
  primaryStatus: string | null;
}

export const googleCampaignLeadFormLinkRowSchema = z
  .object({
    campaignAsset: z.record(z.unknown()).optional(),
    campaign_asset: z.record(z.unknown()).optional(),
    campaign: z.record(z.unknown()).optional(),
    asset: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleCampaignLeadFormLink => {
    const ca = row.campaignAsset ?? row.campaign_asset;
    if (!ca || typeof ca !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing campaignAsset object in GAQL campaign_asset row.",
      });
      return z.NEVER;
    }

    const campaignId =
      extractGoogleNumericId(row.campaign?.id) ?? extractGoogleNumericId(ca.campaign);
    const assetId =
      extractGoogleNumericId(row.asset?.id) ?? extractGoogleNumericId(ca.asset);

    if (!campaignId || !assetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing campaignId or assetId in GAQL campaign_asset row.",
      });
      return z.NEVER;
    }

    const resourceName =
      readOptionalTrimmedString(readSnakeOrCamel(ca, "resourceName", "resource_name")) ??
      `customers/0/campaignAssets/${campaignId}~${assetId}~LEAD_FORM`;
    const status = (readOptionalTrimmedString(ca.status) ?? "ENABLED").toUpperCase();
    const primaryStatus = readOptionalTrimmedString(
      readSnakeOrCamel(ca, "primaryStatus", "primary_status")
    );

    return {
      resourceName,
      campaignId,
      assetId,
      status,
      primaryStatus: primaryStatus ? primaryStatus.toUpperCase() : null,
    };
  });

export interface NormalizedGoogleCustomerLeadFormLink {
  resourceName: string;
  assetId: string;
  status: string;
  primaryStatus: string | null;
}

export const googleCustomerLeadFormLinkRowSchema = z
  .object({
    customerAsset: z.record(z.unknown()).optional(),
    customer_asset: z.record(z.unknown()).optional(),
    asset: z.record(z.unknown()).optional(),
  })
  .transform((row, ctx): NormalizedGoogleCustomerLeadFormLink => {
    const ca = row.customerAsset ?? row.customer_asset;
    if (!ca || typeof ca !== "object") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing customerAsset object in GAQL customer_asset row.",
      });
      return z.NEVER;
    }

    const assetId =
      extractGoogleNumericId(row.asset?.id) ?? extractGoogleNumericId(ca.asset);

    if (!assetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Missing assetId in GAQL customer_asset row.",
      });
      return z.NEVER;
    }

    const resourceName =
      readOptionalTrimmedString(readSnakeOrCamel(ca, "resourceName", "resource_name")) ??
      `customers/0/customerAssets/${assetId}~LEAD_FORM`;
    const status = (readOptionalTrimmedString(ca.status) ?? "ENABLED").toUpperCase();
    const primaryStatus = readOptionalTrimmedString(
      readSnakeOrCamel(ca, "primaryStatus", "primary_status")
    );

    return {
      resourceName,
      assetId,
      status,
      primaryStatus: primaryStatus ? primaryStatus.toUpperCase() : null,
    };
  });
