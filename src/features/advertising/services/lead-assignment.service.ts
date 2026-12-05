import type { DbExecutor } from "@/db";
import { logger } from "@/lib/logger";
import {
  findActiveRulesForTarget,
  findParentCampaignIdForAd,
  incrementAssignedCount,
  saveAssignmentRulesForScope,
  findAllAssignmentRules,
  type AssignmentResolutionScope,
} from "../repositories/assignment.repository";
import type { AssignmentMethod, CampaignAssignmentRuleItem } from "../types";
import {
  saveCampaignAssignmentSchema,
  type SaveCampaignAssignmentInput,
} from "../schemas/advertising.schema";

export interface ResolvedLeadOwner {
  userId: string | null;
  ruleId?: string;
  method: AssignmentMethod;
  resolvedScope?: AssignmentResolutionScope;
}

export interface AssignmentTarget {
  campaignId?: string | null;
  adId?: string | null;
}

export interface ScopedAssignmentConfigDto {
  requestedScope: AssignmentResolutionScope;
  effectiveScope: AssignmentResolutionScope;
  isInherited: boolean;
  method: AssignmentMethod;
  rules: CampaignAssignmentRuleItem[];
}

/**
 * Lead Assignment Service
 * Provider-neutral deterministic deficit-weighted round-robin distribution
 * supporting 3-tier precedence: Ad Override -> Campaign Rules -> Global Default.
 */

export function calculateNextRecipient(
  rules: CampaignAssignmentRuleItem[]
): CampaignAssignmentRuleItem | null {
  const activeRules = rules.filter(
    (r) => r.isActive && r.userId !== null && r.allocatedPercentage > 0
  );
  if (activeRules.length === 0) return null;

  const totalAssigned = activeRules.reduce((sum, r) => sum + r.assignedCount, 0);
  const nextTotal = totalAssigned + 1;

  let bestRule: CampaignAssignmentRuleItem | null = null;
  let maxDeficit = -Infinity;

  for (const rule of activeRules) {
    const targetShare = (nextTotal * rule.allocatedPercentage) / 100;
    const deficit = targetShare - rule.assignedCount;

    if (
      deficit > maxDeficit ||
      (deficit === maxDeficit && bestRule && rule.allocatedPercentage > bestRule.allocatedPercentage) ||
      (deficit === maxDeficit && bestRule && rule.assignedCount < bestRule.assignedCount)
    ) {
      maxDeficit = deficit;
      bestRule = rule;
    }
  }

  return bestRule;
}

function normalizeTarget(
  targetOrCampaignId?: string | null | AssignmentTarget
): AssignmentTarget {
  if (!targetOrCampaignId) {
    return { campaignId: null, adId: null };
  }
  if (typeof targetOrCampaignId === "string") {
    return { campaignId: targetOrCampaignId, adId: null };
  }
  return {
    campaignId: targetOrCampaignId.campaignId ?? null,
    adId: targetOrCampaignId.adId ?? null,
  };
}

/**
 * Resolves the designated salesperson owner for an incoming lead.
 * Precedence: Ad Override -> Campaign Rules -> Global Default -> Unassigned.
 */
export async function resolveLeadOwner(
  targetOrCampaignId?: string | null | AssignmentTarget,
  executor?: DbExecutor
): Promise<ResolvedLeadOwner> {
  const target = normalizeTarget(targetOrCampaignId);
  const { scope, rules } = await findActiveRulesForTarget(target, executor);

  if (rules.length === 0) {
    logger.debug({ target }, "No active assignment rules found; lead remains unassigned.");
    return { userId: null, method: "unassigned", resolvedScope: scope };
  }

  const primaryMethod = rules[0].method;

  if (primaryMethod === "unassigned" || primaryMethod === "manual") {
    return { userId: null, method: primaryMethod, resolvedScope: scope };
  }

  if (primaryMethod === "single") {
    const singleRule = rules.find((r) => r.isActive && r.userId !== null);
    if (singleRule && singleRule.userId) {
      await incrementAssignedCount(singleRule.id, executor).catch((err) => {
        logger.warn({ err, ruleId: singleRule.id }, "Failed to increment single rule count");
      });
      return {
        userId: singleRule.userId,
        ruleId: singleRule.id,
        method: "single",
        resolvedScope: scope,
      };
    }
    return { userId: null, method: "unassigned", resolvedScope: scope };
  }

  if (primaryMethod === "percentage") {
    const nextRecipient = calculateNextRecipient(rules);
    if (nextRecipient && nextRecipient.userId) {
      await incrementAssignedCount(nextRecipient.id, executor).catch((err) => {
        logger.warn({ err, ruleId: nextRecipient.id }, "Failed to increment percentage rule count");
      });
      return {
        userId: nextRecipient.userId,
        ruleId: nextRecipient.id,
        method: "percentage",
        resolvedScope: scope,
      };
    }
  }

  return { userId: null, method: "unassigned", resolvedScope: scope };
}

export async function getScopedAssignmentRules(
  targetOrCampaignId?: string | null | AssignmentTarget
): Promise<ScopedAssignmentConfigDto> {
  const target = normalizeTarget(targetOrCampaignId);
  const requestedScope: AssignmentResolutionScope = target.adId
    ? "ad"
    : target.campaignId
      ? "campaign"
      : "global";

  let effectiveCampaignId = target.campaignId ?? null;
  if (target.adId && !effectiveCampaignId) {
    effectiveCampaignId = await findParentCampaignIdForAd(target.adId);
  }

  const lookup = await findActiveRulesForTarget({
    campaignId: effectiveCampaignId,
    adId: target.adId ?? null,
  });

  const isInherited =
    requestedScope !== "global" && lookup.scope !== requestedScope;

  const method: AssignmentMethod =
    lookup.rules.length > 0 ? lookup.rules[0].method : "unassigned";

  return {
    requestedScope,
    effectiveScope: lookup.scope,
    isInherited,
    method,
    rules: lookup.rules,
  };
}

/**
 * Validates and saves assignment configuration for Global, Campaign, or Ad scope.
 */
export async function configureCampaignAssignments(
  input: SaveCampaignAssignmentInput
): Promise<ScopedAssignmentConfigDto> {
  const validated = saveCampaignAssignmentSchema.parse(input);

  await saveAssignmentRulesForScope({
    campaignId: validated.campaignId ?? null,
    adId: validated.adId ?? null,
    mode: validated.mode,
    method: validated.method,
    rules: validated.rules,
  });

  return await getScopedAssignmentRules({
    campaignId: validated.campaignId ?? null,
    adId: validated.adId ?? null,
  });
}

export async function getCampaignAssignmentRules(
  campaignId?: string | null
): Promise<CampaignAssignmentRuleItem[]> {
  const res = await findActiveRulesForTarget({ campaignId });
  return res.rules;
}

export async function getAllAssignmentRules(): Promise<CampaignAssignmentRuleItem[]> {
  return await findAllAssignmentRules();
}
