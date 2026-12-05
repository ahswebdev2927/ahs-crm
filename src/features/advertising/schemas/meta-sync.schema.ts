import { z } from "zod";

export const metaGraphCampaignSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().optional(),
  effective_status: z.string().optional(),
  objective: z.string().optional(),
  daily_budget: z.union([z.string(), z.number()]).optional(),
  lifetime_budget: z.union([z.string(), z.number()]).optional(),
  start_time: z.string().optional(),
  stop_time: z.string().optional(),
});

export type MetaGraphCampaign = z.infer<typeof metaGraphCampaignSchema>;

export const metaGraphAdSetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().optional(),
  effective_status: z.string().optional(),
  campaign_id: z.string().min(1),
  optimization_goal: z.string().optional(),
  billing_event: z.string().optional(),
});

export type MetaGraphAdSet = z.infer<typeof metaGraphAdSetSchema>;

const metaCtaValueSchema = z
  .object({
    lead_gen_form_id: z.string().optional(),
  })
  .passthrough();

const metaCallToActionSchema = z
  .object({
    type: z.string().optional(),
    value: metaCtaValueSchema.optional(),
  })
  .passthrough();

const metaObjectStorySpecSchema = z
  .object({
    page_id: z.string().optional(),
    link_data: z
      .object({
        call_to_action: metaCallToActionSchema.optional(),
      })
      .passthrough()
      .optional(),
    video_data: z
      .object({
        call_to_action: metaCallToActionSchema.optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const metaGraphAdSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().optional(),
  effective_status: z.string().optional(),
  adset_id: z.string().min(1),
  campaign_id: z.string().optional(),
  creative: z
    .object({
      id: z.string().optional(),
      object_story_spec: metaObjectStorySpecSchema.optional(),
    })
    .passthrough()
    .optional(),
});

export type MetaGraphAd = z.infer<typeof metaGraphAdSchema>;

export function extractExternalLeadFormId(ad: MetaGraphAd): string | null {
  const spec = ad.creative?.object_story_spec;
  if (!spec) return null;
  const fromLink = spec.link_data?.call_to_action?.value?.lead_gen_form_id;
  if (fromLink && fromLink.trim().length > 0) return fromLink.trim();
  const fromVideo = spec.video_data?.call_to_action?.value?.lead_gen_form_id;
  if (fromVideo && fromVideo.trim().length > 0) return fromVideo.trim();
  return null;
}

export const metaGraphLeadFormQuestionSchema = z
  .object({
    key: z.string().optional(),
    label: z.string().optional(),
    type: z.string().optional(),
  })
  .passthrough();

export const metaGraphLeadFormSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().optional(),
  locale: z.string().optional(),
  leads_count: z.number().int().nonnegative().optional(),
  questions: z.array(metaGraphLeadFormQuestionSchema).optional(),
  created_time: z.string().optional(),
});

export type MetaGraphLeadForm = z.infer<typeof metaGraphLeadFormSchema>;
