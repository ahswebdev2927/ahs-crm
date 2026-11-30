import { db, type DbExecutor } from "@/db";
import { eq, and, sql, isNull } from "drizzle-orm";
import { adCampaignAssignments, users } from "@/db/schema";
import type {
  CampaignAssignmentRuleItem,
  AssignmentMethod,
} from "../types";
import type { SingleAssignmentRuleInput } from "../schemas/advertising.schema";

/**
 * Assignment Repository
 * Handles persistent assignment rules and allocation metrics in SQLite/Turso.
 */

export async function findActiveRulesForCampaign(
  campaignId?: string | null,
  executor: DbExecutor = db
): Promise<CampaignAssignmentRuleItem[]> {
  const whereClause = campaignId
    ? and(eq(adCampaignAssignments.campaignId, campaignId), eq(adCampaignAssignments.isActive, true))
    : and(isNull(adCampaignAssignments.campaignId), eq(adCampaignAssignments.isActive, true));

  const rows = await executor
    .select({
      rule: adCampaignAssignments,
      user: {
        id: users.id,
        name: users.name,
        email: users.email,
        status: users.status,
      },
    })
    .from(adCampaignAssignments)
    .innerJoin(users, eq(adCampaignAssignments.userId, users.id))
    .where(whereClause);

  // If campaign-specific rules were searched but none found, fallback to global/default rules
  if (campaignId && rows.length === 0) {
    const globalRows = await executor
      .select({
        rule: adCampaignAssignments,
        user: {
          id: users.id,
          name: users.name,
          email: users.email,
          status: users.status,
        },
      })
      .from(adCampaignAssignments)
      .innerJoin(users, eq(adCampaignAssignments.userId, users.id))
      .where(and(isNull(adCampaignAssignments.campaignId), eq(adCampaignAssignments.isActive, true)));

    return globalRows
      .filter((r) => r.user.status === "active")
      .map((r) => ({
        ...r.rule,
        method: r.rule.method as AssignmentMethod,
        user: r.user,
      }));
  }

  return rows
    .filter((r) => r.user.status === "active")
    .map((r) => ({
      ...r.rule,
      method: r.rule.method as AssignmentMethod,
      user: r.user,
    }));
}

export async function incrementAssignedCount(
  ruleId: string,
  executor: DbExecutor = db
): Promise<void> {
  const now = new Date();
  await executor
    .update(adCampaignAssignments)
    .set({
      assignedCount: sql`${adCampaignAssignments.assignedCount} + 1`,
      updatedAt: now,
    })
    .where(eq(adCampaignAssignments.id, ruleId));
}

export async function saveCampaignAssignmentRules(
  campaignId: string | null,
  method: AssignmentMethod,
  rules: SingleAssignmentRuleInput[]
): Promise<CampaignAssignmentRuleItem[]> {
  const now = new Date();

  await db.transaction(async (tx) => {
    // 1. Remove existing rules for this campaign scope
    if (campaignId) {
      await tx
        .delete(adCampaignAssignments)
        .where(eq(adCampaignAssignments.campaignId, campaignId));
    } else {
      await tx
        .delete(adCampaignAssignments)
        .where(isNull(adCampaignAssignments.campaignId));
    }

    // 2. Insert updated rules
    for (const rule of rules) {
      await tx.insert(adCampaignAssignments).values({
        id: crypto.randomUUID(),
        campaignId: campaignId ?? null,
        method,
        userId: rule.userId,
        allocatedPercentage: rule.allocatedPercentage,
        assignedCount: 0,
        isActive: rule.isActive,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  return await findActiveRulesForCampaign(campaignId);
}

export async function findAllAssignmentRules(): Promise<CampaignAssignmentRuleItem[]> {
  const rows = await db
    .select({
      rule: adCampaignAssignments,
      user: {
        id: users.id,
        name: users.name,
        email: users.email,
        status: users.status,
      },
    })
    .from(adCampaignAssignments)
    .innerJoin(users, eq(adCampaignAssignments.userId, users.id));

  return rows.map((r) => ({
    ...r.rule,
    method: r.rule.method as AssignmentMethod,
    user: r.user,
  }));
}
