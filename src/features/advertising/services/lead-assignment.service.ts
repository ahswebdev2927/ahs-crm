import type { DbExecutor } from "@/db";
import { logger } from "@/lib/logger";
import {
  findActiveRulesForCampaign,
  incrementAssignedCount,
  saveCampaignAssignmentRules,
  findAllAssignmentRules,
} from "../repositories/assignment.repository";
import type { CampaignAssignmentRuleItem } from "../types";
import {
  saveCampaignAssignmentSchema,
  type SaveCampaignAssignmentInput,
} from "../schemas/advertising.schema";

export interface ResolvedLeadOwner {
  userId: string | null;
  ruleId?: string;
  method: "single" | "percentage" | "manual" | "unassigned";
}

/**
 * Lead Assignment Service
 * Implements deterministic deficit-weighted round-robin distribution
 * and unassigned queue fallback.
 */

/**
 * Calculates the best recipient using Deficit-Weighted Allocation.
 * Selects the salesperson whose actual count is furthest below their target ratio.
 */
export function calculateNextRecipient(
  rules: CampaignAssignmentRuleItem[]
): CampaignAssignmentRuleItem | null {
  const activeRules = rules.filter((r) => r.isActive && r.allocatedPercentage > 0);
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

/**
 * Resolves the designated salesperson owner for an incoming lead.
 * If single assignment: returns that user.
 * If percentage assignment: calculates deterministic next recipient and increments count.
 * If no matching rule: returns null (enters unassigned queue).
 */
export async function resolveLeadOwner(
  campaignId?: string | null,
  executor?: DbExecutor
): Promise<ResolvedLeadOwner> {
  const rules = await findActiveRulesForCampaign(campaignId, executor);

  if (rules.length === 0) {
    logger.debug({ campaignId }, "No active assignment rules found; lead remains unassigned.");
    return { userId: null, method: "unassigned" };
  }

  const primaryMethod = rules[0].method;

  if (primaryMethod === "unassigned") {
    return { userId: null, method: "unassigned" };
  }

  if (primaryMethod === "single") {
    const singleRule = rules.find((r) => r.isActive);
    if (singleRule) {
      await incrementAssignedCount(singleRule.id, executor).catch((err) => {
        logger.warn({ err, ruleId: singleRule.id }, "Failed to increment single rule count");
      });
      return {
        userId: singleRule.userId,
        ruleId: singleRule.id,
        method: "single",
      };
    }
    return { userId: null, method: "unassigned" };
  }

  if (primaryMethod === "percentage") {
    const nextRecipient = calculateNextRecipient(rules);
    if (nextRecipient) {
      await incrementAssignedCount(nextRecipient.id, executor).catch((err) => {
        logger.warn({ err, ruleId: nextRecipient.id }, "Failed to increment percentage rule count");
      });
      return {
        userId: nextRecipient.userId,
        ruleId: nextRecipient.id,
        method: "percentage",
      };
    }
  }

  return { userId: null, method: "unassigned" };
}

/**
 * Validates and saves campaign assignment configuration.
 */
export async function configureCampaignAssignments(
  input: SaveCampaignAssignmentInput
): Promise<CampaignAssignmentRuleItem[]> {
  const validated = saveCampaignAssignmentSchema.parse(input);

  return await saveCampaignAssignmentRules(
    validated.campaignId ?? null,
    validated.method,
    validated.rules
  );
}

export async function getCampaignAssignmentRules(
  campaignId?: string | null
): Promise<CampaignAssignmentRuleItem[]> {
  return await findActiveRulesForCampaign(campaignId);
}

export async function getAllAssignmentRules(): Promise<CampaignAssignmentRuleItem[]> {
  return await findAllAssignmentRules();
}
