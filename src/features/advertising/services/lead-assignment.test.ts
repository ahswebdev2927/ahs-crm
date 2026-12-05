import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  adAdGroups,
  adAds,
  adCampaignAssignments,
  adCampaigns,
  roles,
  users,
} from "@/db/schema";
import {
  calculateNextRecipient,
  configureCampaignAssignments,
  resolveLeadOwner,
} from "./lead-assignment.service";
import type { CampaignAssignmentRuleItem } from "../types";

function mockRule(
  userId: string,
  allocatedPercentage: number,
  assignedCount: number = 0
): CampaignAssignmentRuleItem {
  return {
    id: `rule-${userId}`,
    campaignId: "test-campaign",
    method: "percentage",
    userId,
    allocatedPercentage,
    assignedCount,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe("Phase 0.8 - Lead Assignment Service Unit Tests", () => {
  describe("Deficit-Weighted Round-Robin Distribution", () => {
    it("should distribute 10 leads exactly 50/50 between two sales reps", () => {
      const rules = [mockRule("rep-A", 50, 0), mockRule("rep-B", 50, 0)];

      for (let i = 0; i < 10; i++) {
        const next = calculateNextRecipient(rules);
        assert.ok(next);
        next.assignedCount += 1;
      }

      assert.equal(rules[0].assignedCount, 5, "Rep A must receive exactly 5 leads");
      assert.equal(rules[1].assignedCount, 5, "Rep B must receive exactly 5 leads");
    });

    it("should distribute 10 leads exactly 70/30 between two sales reps", () => {
      const rules = [mockRule("rep-A", 70, 0), mockRule("rep-B", 30, 0)];

      for (let i = 0; i < 10; i++) {
        const next = calculateNextRecipient(rules);
        assert.ok(next);
        next.assignedCount += 1;
      }

      assert.equal(rules[0].assignedCount, 7, "Rep A must receive exactly 7 leads");
      assert.equal(rules[1].assignedCount, 3, "Rep B must receive exactly 3 leads");
    });

    it("should distribute 20 leads in exact 50/30/20 ratio across three sales reps", () => {
      const rules = [
        mockRule("rep-A", 50, 0),
        mockRule("rep-B", 30, 0),
        mockRule("rep-C", 20, 0),
      ];

      for (let i = 0; i < 20; i++) {
        const next = calculateNextRecipient(rules);
        assert.ok(next);
        next.assignedCount += 1;
      }

      assert.equal(rules[0].assignedCount, 10, "Rep A (50%) must receive exactly 10 leads");
      assert.equal(rules[1].assignedCount, 6, "Rep B (30%) must receive exactly 6 leads");
      assert.equal(rules[2].assignedCount, 4, "Rep C (20%) must receive exactly 4 leads");
    });

    it("should handle active and inactive rule flags safely", () => {
      const rules = [
        mockRule("rep-A", 50, 0),
        { ...mockRule("rep-B", 50, 0), isActive: false },
      ];

      const next = calculateNextRecipient(rules);
      assert.ok(next);
      assert.equal(next.userId, "rep-A");
    });

    it("should return null if no active rules have positive percentage", () => {
      const rules = [mockRule("rep-A", 0, 0)];
      const next = calculateNextRecipient(rules);
      assert.equal(next, null);
    });
  });

  describe("Phase 2.4 - 3-Tier Precedence (Ad -> Campaign -> Global)", () => {
    const ROLE_ID = 999005;
    const REP_1 = "test-assign-rep-1";
    const REP_2 = "test-assign-rep-2";
    const CAMP_A = "test-assign-camp-a";
    const CAMP_B = "test-assign-camp-b";
    const GROUP_A = "test-assign-group-a";
    const AD_A1 = "test-assign-ad-a1";
    const AD_A2 = "test-assign-ad-a2";

    async function cleanup() {
      await db
        .delete(adCampaignAssignments)
        .where(inArray(adCampaignAssignments.campaignId, [CAMP_A, CAMP_B]));
      await db
        .delete(adCampaignAssignments)
        .where(inArray(adCampaignAssignments.adId, [AD_A1, AD_A2]));
      await db.delete(adAds).where(inArray(adAds.id, [AD_A1, AD_A2]));
      await db.delete(adAdGroups).where(eq(adAdGroups.id, GROUP_A));
      await db.delete(adCampaigns).where(inArray(adCampaigns.id, [CAMP_A, CAMP_B]));
      await db.delete(users).where(inArray(users.id, [REP_1, REP_2]));
      await db.delete(roles).where(eq(roles.id, ROLE_ID));
    }

    before(async () => {
      await cleanup();
      await db.insert(roles).values({
        id: ROLE_ID,
        name: "Test Assign Role",
        code: "test_assign_role",
      });
      await db.insert(users).values([
        {
          id: REP_1,
          name: "Rep One",
          email: "rep1-assign@test.local",
          passwordHash: "hash",
          roleId: ROLE_ID,
          status: "active",
        },
        {
          id: REP_2,
          name: "Rep Two",
          email: "rep2-assign@test.local",
          passwordHash: "hash",
          roleId: ROLE_ID,
          status: "active",
        },
      ]);
      await db.insert(adCampaigns).values([
        { id: CAMP_A, platform: "meta", externalCampaignId: "ext_a", name: "Camp A" },
        { id: CAMP_B, platform: "meta", externalCampaignId: "ext_b", name: "Camp B" },
      ]);
      await db.insert(adAdGroups).values({
        id: GROUP_A,
        campaignId: CAMP_A,
        externalAdGroupId: "ext_g_a",
        name: "Group A",
      });
      await db.insert(adAds).values([
        { id: AD_A1, adGroupId: GROUP_A, externalAdId: "ext_ad_1", name: "Ad 1" },
        { id: AD_A2, adGroupId: GROUP_A, externalAdId: "ext_ad_2", name: "Ad 2" },
      ]);
    });

    after(async () => {
      await cleanup();
    });

    it("resolves Ad Override -> Campaign Rule -> Inherit independently", async () => {
      // Campaign A -> REP_1, Campaign B -> REP_2
      await configureCampaignAssignments({
        campaignId: CAMP_A,
        mode: "override",
        method: "single",
        rules: [{ userId: REP_1, allocatedPercentage: 100, isActive: true }],
      });
      await configureCampaignAssignments({
        campaignId: CAMP_B,
        mode: "override",
        method: "single",
        rules: [{ userId: REP_2, allocatedPercentage: 100, isActive: true }],
      });

      // Ad A2 has no override -> inherits Campaign A (REP_1)
      const inherited = await resolveLeadOwner({ campaignId: CAMP_A, adId: AD_A2 });
      assert.equal(inherited.userId, REP_1);
      assert.equal(inherited.resolvedScope, "campaign");

      // Ad A1 overrides to REP_2
      await configureCampaignAssignments({
        adId: AD_A1,
        mode: "override",
        method: "single",
        rules: [{ userId: REP_2, allocatedPercentage: 100, isActive: true }],
      });
      const overridden = await resolveLeadOwner({ campaignId: CAMP_A, adId: AD_A1 });
      assert.equal(overridden.userId, REP_2);
      assert.equal(overridden.resolvedScope, "ad");

      // Ad A1 explicit unassigned override -> does NOT fall back to Campaign A
      await configureCampaignAssignments({
        adId: AD_A1,
        mode: "override",
        method: "unassigned",
        rules: [],
      });
      const explicitUnassigned = await resolveLeadOwner({ campaignId: CAMP_A, adId: AD_A1 });
      assert.equal(explicitUnassigned.userId, null);
      assert.equal(explicitUnassigned.method, "unassigned");
      assert.equal(explicitUnassigned.resolvedScope, "ad");

      // Reset Ad A1 to inherit -> falls back to Campaign A (REP_1)
      await configureCampaignAssignments({
        adId: AD_A1,
        mode: "inherit",
        method: "unassigned",
        rules: [],
      });
      const resetToInherit = await resolveLeadOwner({ campaignId: CAMP_A, adId: AD_A1 });
      assert.equal(resetToInherit.userId, REP_1);
      assert.equal(resetToInherit.resolvedScope, "campaign");

      // Campaign B remains untouched (REP_2)
      const campB = await resolveLeadOwner({ campaignId: CAMP_B });
      assert.equal(campB.userId, REP_2);
    });
  });
});
