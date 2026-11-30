"use client";

import * as React from "react";
import {
  getCampaignsAction,
  getEligibleRepsAction,
  getAssignmentRulesAction,
  saveAssignmentRulesAction,
} from "@/features/advertising/actions/advertising.actions";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sliders,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Save,
  Users,
} from "lucide-react";

type AssignmentMethod = "percentage" | "single" | "unassigned";

export default function CampaignsAndRulesPage() {
  const [campaigns, setCampaigns] = React.useState<Awaited<ReturnType<typeof getCampaignsAction>>>([]);
  const [reps, setReps] = React.useState<Awaited<ReturnType<typeof getEligibleRepsAction>>>([]);
  const [selectedCampaignId, setSelectedCampaignId] = React.useState<string>("global");
  const [method, setMethod] = React.useState<AssignmentMethod>("percentage");
  const [rules, setRules] = React.useState<
    Array<{ userId: string; allocatedPercentage: number; isActive: boolean }>
  >([]);

  const [isLoading, setIsLoading] = React.useState<boolean>(true);
  const [refreshKey, setRefreshKey] = React.useState<number>(0);
  const [isSaving, setIsSaving] = React.useState<boolean>(false);
  const [statusMessage, setStatusMessage] = React.useState<{ type: "success" | "error"; text: string } | null>(null);

  // Load campaigns and sales reps
  React.useEffect(() => {
    async function loadInitial() {
      try {
        const [cList, rList] = await Promise.all([
          getCampaignsAction(),
          getEligibleRepsAction(),
        ]);
        setCampaigns(cList);
        setReps(rList);
      } catch (err) {
        console.error("Failed to load initial assignment data", err);
      }
    }
    loadInitial();
  }, []);

  // Load existing rules whenever selectedCampaignId changes
  React.useEffect(() => {
    let cancelled = false;
    async function loadRules() {
      try {
        const campId = selectedCampaignId === "global" ? null : selectedCampaignId;
        const existingRules = await getAssignmentRulesAction(campId);
        if (cancelled) return;

        if (existingRules.length > 0) {
          setMethod(existingRules[0].method as AssignmentMethod);
          setRules(
            existingRules.map((r) => ({
              userId: r.userId,
              allocatedPercentage: r.allocatedPercentage,
              isActive: r.isActive,
            }))
          );
        } else {
          setMethod("percentage");
          setRules([]);
        }
      } catch (err) {
        console.error("Failed to load rules", err);
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    loadRules();
    return () => {
      cancelled = true;
    };
  }, [selectedCampaignId, refreshKey]);

  const loadRules = () => {
    setIsLoading(true);
    setStatusMessage(null);
    setRefreshKey((k) => k + 1);
  };

  // Add rule row
  const handleAddRep = () => {
    const unallocated = reps.find((r) => !rules.some((rule) => rule.userId === r.id));
    if (unallocated) {
      const currentSum = rules.reduce((acc, r) => acc + r.allocatedPercentage, 0);
      const remaining = Math.max(0, 100 - currentSum);
      setRules([...rules, { userId: unallocated.id, allocatedPercentage: remaining, isActive: true }]);
    }
  };

  // Remove rule row
  const handleRemoveRule = (index: number) => {
    setRules(rules.filter((_, idx) => idx !== index));
  };

  // Update allocation
  const handleUpdatePercentage = (index: number, val: number) => {
    const updated = [...rules];
    updated[index].allocatedPercentage = Math.min(100, Math.max(0, val));
    setRules(updated);
  };

  // Update user
  const handleUpdateUser = (index: number, userId: string) => {
    const updated = [...rules];
    updated[index].userId = userId;
    setRules(updated);
  };

  const totalPercentage = rules
    .filter((r) => r.isActive)
    .reduce((sum, r) => sum + (Number(r.allocatedPercentage) || 0), 0);

  const isPercentageValid = method !== "percentage" || totalPercentage === 100;

  // Save rules
  const handleSave = async () => {
    setStatusMessage(null);
    if (method === "percentage" && totalPercentage !== 100) {
      setStatusMessage({
        type: "error",
        text: `Allocations must sum to exactly 100%. Current sum: ${totalPercentage}%.`,
      });
      return;
    }

    if (method === "single" && rules.length !== 1) {
      setStatusMessage({
        type: "error",
        text: "Please select exactly one salesperson for single assignment.",
      });
      return;
    }

    setIsSaving(true);
    try {
      await saveAssignmentRulesAction({
        campaignId: selectedCampaignId === "global" ? null : selectedCampaignId,
        method,
        rules: method === "unassigned" ? [] : rules,
      });
      setStatusMessage({
        type: "success",
        text: "Assignment rules successfully saved and active!",
      });
    } catch (err: unknown) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save assignment rules.",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card className="border-border/80 shadow-2xs">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Sliders className="h-4 w-4 text-primary" />
                Campaign Lead Distribution Engine
              </CardTitle>
              <CardDescription className="text-xs">
                Configure deterministic percentage-based lead distribution (50/30/20) or single salesperson routing.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Campaign Selector & Method */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-lg bg-muted/20 border border-border/60">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Target Campaign Scope</label>
              <Select
                value={selectedCampaignId}
                onValueChange={(val) => {
                  if (val) {
                    setIsLoading(true);
                    setStatusMessage(null);
                    setSelectedCampaignId(val);
                  }
                }}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Select campaign" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">★ Global Default (All Unmapped Campaigns)</SelectItem>
                  {campaigns.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({c.platform.toUpperCase()})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Specific campaign rules take priority over the global fallback rule.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Distribution Strategy</label>
              <Select
                value={method}
                onValueChange={(val) => {
                  if (val) setMethod(val as AssignmentMethod);
                }}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Select strategy" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="percentage">Percentage Allocation (e.g. 50/30/20)</SelectItem>
                  <SelectItem value="single">Single Representative (100% to one rep)</SelectItem>
                  <SelectItem value="unassigned">Unassigned Queue (Manual Triage)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Deterministic weighted round-robin ensures exact proportional distribution.
              </p>
            </div>
          </div>

          {/* Allocation Rules Builder */}
          {method === "unassigned" ? (
            <div className="p-8 text-center border border-dashed rounded-lg bg-muted/10">
              <Users className="h-8 w-8 text-muted-foreground mx-auto mb-2 opacity-50" />
              <div className="text-sm font-medium text-foreground">Unassigned Queue Active</div>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                Incoming leads for this campaign will enter the system with no owner assigned, visible to Sales Managers in the Unassigned triage queue.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Sales Representative Allocations
                  </h3>
                  {method === "percentage" && (
                    <Badge
                      variant={isPercentageValid ? "default" : "destructive"}
                      className="text-[10px] font-mono"
                    >
                      Total: {totalPercentage}% / 100%
                    </Badge>
                  )}
                </div>

                {method === "percentage" && rules.length < reps.length && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAddRep}
                    className="h-7 text-xs gap-1"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Rep</span>
                  </Button>
                )}
              </div>

              {rules.length === 0 ? (
                <div className="p-6 text-center border border-dashed rounded-lg text-xs text-muted-foreground">
                  No allocation rules configured yet. Click &quot;Add Rep&quot; to add salespeople to this campaign.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {rules.map((rule, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-3 p-3 rounded-lg border border-border/60 bg-card shadow-2xs"
                    >
                      {/* Rep Selector */}
                      <div className="flex-1">
                        <Select
                          value={rule.userId}
                          onValueChange={(val) => {
                            if (val) handleUpdateUser(idx, val);
                          }}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue placeholder="Select salesperson" />
                          </SelectTrigger>
                          <SelectContent>
                            {reps.map((r) => (
                              <SelectItem key={r.id} value={r.id}>
                                {r.name} ({r.roleName})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      {/* Percentage or 100% badge */}
                      {method === "percentage" ? (
                        <div className="flex items-center gap-1.5 w-28">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            value={rule.allocatedPercentage}
                            onChange={(e) => handleUpdatePercentage(idx, Number(e.target.value))}
                            className="h-8 text-xs font-mono text-right"
                          />
                          <span className="text-xs font-bold text-muted-foreground">%</span>
                        </div>
                      ) : (
                        <Badge variant="secondary" className="text-xs">
                          100% of Leads
                        </Badge>
                      )}

                      {/* Remove Button */}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveRule(idx)}
                        className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Status Feedback Banner */}
          {statusMessage && (
            <div
              className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
                statusMessage.type === "success"
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                  : "bg-destructive/10 text-destructive border border-destructive/20"
              }`}
            >
              {statusMessage.type === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}

          {/* Action Footer */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={loadRules}
              disabled={isLoading || isSaving}
              className="text-xs h-8"
            >
              Reset
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleSave}
              disabled={isLoading || isSaving || (method === "percentage" && !isPercentageValid)}
              className="text-xs h-8 gap-1.5"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{isSaving ? "Saving..." : "Save Assignment Rules"}</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
