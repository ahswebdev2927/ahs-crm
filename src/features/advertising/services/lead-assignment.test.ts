import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { calculateNextRecipient } from "./lead-assignment.service";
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
});
