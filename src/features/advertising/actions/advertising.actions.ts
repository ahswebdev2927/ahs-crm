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
  getScopedAssignmentRules,
  configureCampaignAssignments,
  type AssignmentTarget,
} from "../services/lead-assignment.service";
import {
  getMetaAdvertisingHierarchy,
  getMetaSyncStatus,
} from "../services/meta-sync.service";
import {
  getGoogleAdvertisingHierarchy,
  getGoogleSyncStatus,
} from "../services/google-sync.service";
import { getGoogleWebhookStatus } from "../services/google-webhook.service";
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

export async function getAssignmentRulesAction(
  target?: string | null | AssignmentTarget
) {
  await checkPermission("advertising:view");
  return await getScopedAssignmentRules(target);
}

export async function getAdvertisingHierarchyAction() {
  await checkPermission("advertising:view");
  const scope = { ownershipType: "ahs" as const, customerId: null };
  const [hierarchy, syncStatus] = await Promise.all([
    getMetaAdvertisingHierarchy(scope),
    getMetaSyncStatus(scope),
  ]);
  return { hierarchy, syncStatus };
}

export async function getGoogleAdvertisingHierarchyAction() {
  await checkPermission("advertising:view");
  const scope = { ownershipType: "ahs" as const, customerId: null };
  const [hierarchy, syncStatus] = await Promise.all([
    getGoogleAdvertisingHierarchy(scope),
    getGoogleSyncStatus(scope),
  ]);
  return { hierarchy, syncStatus };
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

export async function getGoogleWebhookStatusAction() {
  await checkPermission("advertising:view");
  return await getGoogleWebhookStatus();
}
