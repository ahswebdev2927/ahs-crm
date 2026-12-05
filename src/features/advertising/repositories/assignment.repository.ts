import crypto from "crypto";
import { db, type DbExecutor } from "@/db";
import { eq, and, sql, isNull } from "drizzle-orm";
import { adAdGroups, adAds, adCampaignAssignments, users } from "@/db/schema";
import type {
  CampaignAssignmentRuleItem,
  AssignmentMethod,
} from "../types";
import type { SingleAssignmentRuleInput } from "../schemas/advertising.schema";

/**
 * Assignment Repository
 * Handles persistent assignment rules and allocation metrics in SQLite/Turso.
 * Supports 3-tier precedence: Ad Override -> Campaign Rules -> Global Default.
 */

export type AssignmentResolutionScope = "ad" | "campaign" | "global";

export interface ScopedAssignmentLookupResult {
  scope: AssignmentResolutionScope;
  rules: CampaignAssignmentRuleItem[];
}

async function queryRulesWhere(
  whereClause: ReturnType<typeof and>,
  executor: DbExecutor
): Promise<CampaignAssignmentRuleItem[]> {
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
    .leftJoin(users, eq(adCampaignAssignments.userId, users.id))
    .where(whereClause);

  return rows
    .filter((r) => r.rule.userId === null || (r.user !== null && r.user.status === "active"))
    .map((r) => ({
      ...r.rule,
      method: r.rule.method as AssignmentMethod,
      user: r.user
        ? {
            id: r.user.id,
            name: r.user.name,
            email: r.user.email,
          }
        : null,
    }));
}

export async function findParentCampaignIdForAd(
  adId: string,
  executor: DbExecutor = db
): Promise<string | null> {
  const [row] = await executor
    .select({ campaignId: adAdGroups.campaignId })
    .from(adAds)
    .innerJoin(adAdGroups, eq(adAds.adGroupId, adAdGroups.id))
    .where(eq(adAds.id, adId))
    .limit(1);
  return row?.campaignId ?? null;
}

export async function findActiveRulesForTarget(
  target: { campaignId?: string | null; adId?: string | null },
  executor: DbExecutor = db
): Promise<ScopedAssignmentLookupResult> {
  if (target.adId) {
    const adRules = await queryRulesWhere(
      and(
        eq(adCampaignAssignments.adId, target.adId),
        isNull(adCampaignAssignments.campaignId),
        eq(adCampaignAssignments.isActive, true)
      ),
      executor
    );
    if (adRules.length > 0) {
      return { scope: "ad", rules: adRules };
    }
  }

  if (target.campaignId) {
    const campaignRules = await queryRulesWhere(
      and(
        eq(adCampaignAssignments.campaignId, target.campaignId),
        isNull(adCampaignAssignments.adId),
        eq(adCampaignAssignments.isActive, true)
      ),
      executor
    );
    if (campaignRules.length > 0) {
      return { scope: "campaign", rules: campaignRules };
    }
  }

  const globalRules = await queryRulesWhere(
    and(
      isNull(adCampaignAssignments.campaignId),
      isNull(adCampaignAssignments.adId),
      eq(adCampaignAssignments.isActive, true)
    ),
    executor
  );

  return { scope: "global", rules: globalRules };
}

export async function findActiveRulesForCampaign(
  campaignId?: string | null,
  executor: DbExecutor = db
): Promise<CampaignAssignmentRuleItem[]> {
  const result = await findActiveRulesForTarget({ campaignId }, executor);
  return result.rules;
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

export async function saveAssignmentRulesForScope(input: {
  campaignId?: string | null;
  adId?: string | null;
  mode: "inherit" | "override";
  method: AssignmentMethod;
  rules: SingleAssignmentRuleInput[];
}): Promise<ScopedAssignmentLookupResult> {
  const now = new Date();
  const campaignId = input.campaignId ?? null;
  const adId = input.adId ?? null;

  await db.transaction(async (tx) => {
    if (adId) {
      await tx
        .delete(adCampaignAssignments)
        .where(
          and(
            eq(adCampaignAssignments.adId, adId),
            isNull(adCampaignAssignments.campaignId)
          )
        );
    } else if (campaignId) {
      await tx
        .delete(adCampaignAssignments)
        .where(
          and(
            eq(adCampaignAssignments.campaignId, campaignId),
            isNull(adCampaignAssignments.adId)
          )
        );
    } else {
      await tx
        .delete(adCampaignAssignments)
        .where(
          and(
            isNull(adCampaignAssignments.campaignId),
            isNull(adCampaignAssignments.adId)
          )
        );
    }

    if (input.mode === "inherit") {
      return;
    }

    if (input.method === "unassigned" || input.method === "manual") {
      await tx.insert(adCampaignAssignments).values({
        id: crypto.randomUUID(),
        campaignId,
        adId,
        method: input.method,
        userId: null,
        allocatedPercentage: 0,
        assignedCount: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      return;
    }

    for (const rule of input.rules) {
      await tx.insert(adCampaignAssignments).values({
        id: crypto.randomUUID(),
        campaignId,
        adId,
        method: input.method,
        userId: rule.userId,
        allocatedPercentage: rule.allocatedPercentage,
        assignedCount: 0,
        isActive: rule.isActive,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  return await findActiveRulesForTarget({ campaignId, adId });
}

export async function saveCampaignAssignmentRules(
  campaignId: string | null,
  method: AssignmentMethod,
  rules: SingleAssignmentRuleInput[]
): Promise<CampaignAssignmentRuleItem[]> {
  const res = await saveAssignmentRulesForScope({
    campaignId,
    adId: null,
    mode: "override",
    method,
    rules,
  });
  return res.rules;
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
    .leftJoin(users, eq(adCampaignAssignments.userId, users.id));

  return rows.map((r) => ({
    ...r.rule,
    method: r.rule.method as AssignmentMethod,
    user: r.user
      ? {
          id: r.user.id,
          name: r.user.name,
          email: r.user.email,
        }
      : null,
  }));
}
