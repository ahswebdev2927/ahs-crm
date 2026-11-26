"use server";

import { checkPermission } from "@/features/auth/services/authorization.service";
import {
  getAdvertisingOverviewMetrics,
  getIncomingLeadsPaginated,
  getCampaignsList,
  getEligibleSalesReps,
  getPlatformConnectionsList,
} from "../services/advertising-ui.service";
import {
  getCampaignAssignmentRules,
  configureCampaignAssignments,
} from "../services/lead-assignment.service";
import {
  incomingLeadQuerySchema,
  saveCampaignAssignmentSchema,
  type IncomingLeadQueryInput,
  type SaveCampaignAssignmentInput,
} from "../schemas/advertising.schema";

export async function getAdvertisingMetricsAction() {
  await checkPermission("advertising:view");
  return await getAdvertisingOverviewMetrics();
}

export async function getIncomingLeadsAction(params: IncomingLeadQueryInput) {
  await checkPermission("advertising:view");
  const validated = incomingLeadQuerySchema.parse(params);
  return await getIncomingLeadsPaginated(validated);
}

export async function getCampaignsAction() {
  await checkPermission("advertising:view");
  return await getCampaignsList();
}

export async function getEligibleRepsAction() {
  await checkPermission("advertising:view");
  return await getEligibleSalesReps();
}

export async function getAssignmentRulesAction(campaignId?: string | null) {
  await checkPermission("advertising:view");
  return await getCampaignAssignmentRules(campaignId);
}

export async function saveAssignmentRulesAction(input: SaveCampaignAssignmentInput) {
  await checkPermission("advertising:manage");
  const validated = saveCampaignAssignmentSchema.parse(input);
  return await configureCampaignAssignments(validated);
}

export async function getConnectionsAction() {
  await checkPermission("advertising:view");
  return await getPlatformConnectionsList();
}
