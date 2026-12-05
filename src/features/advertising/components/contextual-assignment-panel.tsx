"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  RotateCcw,
  Save,
  Sliders,
  Trash2,
} from "lucide-react";
import {
  getAssignmentRulesAction,
  saveAssignmentRulesAction,
} from "../actions/advertising.actions";
import type { AssignmentMethod } from "../types";
import type { SelectedAssignmentTarget } from "./meta-hierarchy-sync-panel";

export interface EligibleRepItem {
  id: string;
  name: string;
  email: string;
  roleName: string;
  roleCode: string;
}

interface ContextualAssignmentPanelProps {
  selectedTarget: SelectedAssignmentTarget;
  onSelectTarget: (target: SelectedAssignmentTarget) => void;
  reps: EligibleRepItem[];
  canManage: boolean;
  onRulesChanged: () => Promise<void>;
}

export function ContextualAssignmentPanel({
  selectedTarget,
  onSelectTarget,
  reps,
  canManage,
  onRulesChanged,
}: ContextualAssignmentPanelProps) {
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [mode, setMode] = React.useState<"inherit" | "override">("override");
  const [effectiveScope, setEffectiveScope] = React.useState<"ad" | "campaign" | "global">("global");
  const [method, setMethod] = React.useState<AssignmentMethod>("percentage");
  const [rules, setRules] = React.useState<
    Array<{ userId: string; allocatedPercentage: number; isActive: boolean }>
  >([]);
  const [feedback, setFeedback] = React.useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const applyConfig = React.useCallback(
    (config: Awaited<ReturnType<typeof getAssignmentRulesAction>>) => {
      setEffectiveScope(config.effectiveScope);
      setMode(
        selectedTarget.type === "global"
          ? "override"
          : config.isInherited
            ? "inherit"
            : "override"
      );
      setMethod(config.method);
      setRules(
        config.rules
          .filter((r): r is typeof r & { userId: string } => r.userId !== null)
          .map((r) => ({
            userId: r.userId,
            allocatedPercentage: r.allocatedPercentage,
            isActive: r.isActive,
          }))
      );
    },
    [selectedTarget.type]
  );

  const loadRules = React.useCallback(async () => {
    const targetPayload =
      selectedTarget.type === "ad"
        ? { campaignId: selectedTarget.campaignId, adId: selectedTarget.id }
        : selectedTarget.type === "campaign"
          ? { campaignId: selectedTarget.id, adId: null }
          : { campaignId: null, adId: null };

    const config = await getAssignmentRulesAction(targetPayload);
    applyConfig(config);
  }, [selectedTarget, applyConfig]);

  React.useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const targetPayload =
          selectedTarget.type === "ad"
            ? { campaignId: selectedTarget.campaignId, adId: selectedTarget.id }
            : selectedTarget.type === "campaign"
              ? { campaignId: selectedTarget.id, adId: null }
              : { campaignId: null, adId: null };

        const config = await getAssignmentRulesAction(targetPayload);
        if (!cancelled) {
          applyConfig(config);
        }
      } catch {
        if (!cancelled) {
          setFeedback({
            type: "error",
            text: "Failed to load assignment rules for this selection.",
          });
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedTarget, applyConfig]);

  const totalPercentage = rules
    .filter((r) => r.isActive)
    .reduce((sum, r) => sum + r.allocatedPercentage, 0);

  const handleAddRep = () => {
    const available = reps.find((rep) => !rules.some((r) => r.userId === rep.id));
    if (!available) return;
    const remaining = Math.max(0, 100 - totalPercentage);
    setRules([
      ...rules,
      {
        userId: available.id,
        allocatedPercentage: method === "single" ? 100 : remaining,
        isActive: true,
      },
    ]);
  };

  const handleSave = async (overrideMode?: "inherit" | "override") => {
    const nextMode = selectedTarget.type === "global" ? "override" : (overrideMode ?? mode);
    setIsSaving(true);
    setFeedback(null);

    try {
      const payload = {
        campaignId: selectedTarget.type === "campaign" ? selectedTarget.id : null,
        adId: selectedTarget.type === "ad" ? selectedTarget.id : null,
        mode: nextMode,
        method,
        rules:
          nextMode === "override" && (method === "percentage" || method === "single")
            ? rules
            : [],
      };

      await saveAssignmentRulesAction(payload);
      await loadRules();
      await onRulesChanged();
      setFeedback({
        type: "success",
        text:
          nextMode === "inherit"
            ? "Custom override cleared. Now inheriting from parent rules."
            : "Assignment rules saved.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save assignment rules.",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const isGlobal = selectedTarget.type === "global";
  const canEditFields = canManage && (isGlobal || mode === "override");

  return (
    <Card className="border-border/80 shadow-2xs sticky top-4">
      <CardHeader className="pb-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Sliders className="h-4 w-4 text-primary" />
            <span>Assignment Rules</span>
          </CardTitle>
          {!isGlobal && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onSelectTarget({ type: "global" })}
            >
              Global Default
            </Button>
          )}
        </div>

        <CardDescription className="text-xs">
          {selectedTarget.type === "global" && (
            <span>Configuring <strong>Global Default</strong> fallback for all campaigns and ads without custom rules.</span>
          )}
          {selectedTarget.type === "campaign" && (
            <span>
              Campaign: <strong>{selectedTarget.name}</strong> ({selectedTarget.accountName})
            </span>
          )}
          {selectedTarget.type === "ad" && (
            <span>
              Ad: <strong>{selectedTarget.name}</strong> · Campaign: {selectedTarget.campaignName}
            </span>
          )}
        </CardDescription>

        {/* Inheritance vs Override Toggle */}
        {!isGlobal && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 p-2">
            <div className="text-xs">
              <div className="font-medium">
                {mode === "inherit" ? "Inheriting from parent" : "Custom Override active"}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {mode === "inherit"
                  ? `Currently resolving from: ${effectiveScope === "campaign" ? "Parent Campaign" : "Global Default"}`
                  : "Overrides parent campaign and global default rules."}
              </div>
            </div>
            {canManage && (
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant={mode === "inherit" ? "default" : "outline"}
                  className="h-7 px-2 text-[11px]"
                  disabled={isSaving}
                  onClick={() => {
                    setMode("inherit");
                    void handleSave("inherit");
                  }}
                >
                  Inherit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={mode === "override" ? "default" : "outline"}
                  className="h-7 px-2 text-[11px]"
                  disabled={isSaving}
                  onClick={() => setMode("override")}
                >
                  Customize
                </Button>
              </div>
            )}
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-4">
        {isLoading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading assignment configuration...
          </div>
        ) : (
          <>
            {/* Method Selection */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Distribution Method</label>
              <Select
                value={method}
                onValueChange={(val) => {
                  const next = val as AssignmentMethod;
                  setMethod(next);
                  if (next === "single" && rules.length > 1) {
                    setRules([{ ...rules[0], allocatedPercentage: 100 }]);
                  }
                }}
                disabled={!canEditFields || isSaving}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="percentage">Percentage Split (Round-Robin)</SelectItem>
                  <SelectItem value="single">Single Representative</SelectItem>
                  <SelectItem value="unassigned">Unassigned Queue</SelectItem>
                  <SelectItem value="manual">Manual Assignment</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {(method === "unassigned" || method === "manual") && (
              <div className="rounded-md border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground">
                {method === "unassigned"
                  ? "Incoming leads for this target will remain in the Unassigned Queue."
                  : "Incoming leads for this target are marked for manual assignment by a manager."}
              </div>
            )}

            {(method === "percentage" || method === "single") && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium">
                    {method === "single" ? "Assigned Representative" : "Sales Rep Allocations"}
                  </span>
                  {canEditFields && (method === "percentage" || rules.length === 0) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs gap-1"
                      onClick={handleAddRep}
                      disabled={isSaving || rules.length >= reps.length}
                    >
                      <Plus className="h-3 w-3" />
                      <span>Add Rep</span>
                    </Button>
                  )}
                </div>

                {rules.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    No representatives configured yet. Click <strong>Add Rep</strong> to assign.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {rules.map((rule, idx) => (
                      <div
                        key={idx}
                        className="flex items-center gap-2 rounded-md border border-border/70 p-2"
                      >
                        <Select
                          value={rule.userId}
                          onValueChange={(val) => {
                            if (!val) return;
                            const updated = [...rules];
                            updated[idx] = { ...updated[idx], userId: val };
                            setRules(updated);
                          }}
                          disabled={!canEditFields || isSaving}
                        >
                          <SelectTrigger className="h-7 text-xs flex-1">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {reps.map((rep) => (
                              <SelectItem key={rep.id} value={rep.id}>
                                {rep.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        {method === "percentage" && (
                          <div className="flex items-center gap-1 w-20 shrink-0">
                            <Input
                              type="number"
                              min={0}
                              max={100}
                              value={rule.allocatedPercentage}
                              onChange={(e) => {
                                const val = Math.max(
                                  0,
                                  Math.min(100, Number.parseInt(e.target.value || "0", 10))
                                );
                                const updated = [...rules];
                                updated[idx] = { ...updated[idx], allocatedPercentage: val };
                                setRules(updated);
                              }}
                              className="h-7 text-xs px-2"
                              disabled={!canEditFields || isSaving}
                              aria-label="Allocated percentage"
                            />
                            <span className="text-xs text-muted-foreground">%</span>
                          </div>
                        )}

                        {canEditFields && (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0"
                            onClick={() => setRules(rules.filter((_, i) => i !== idx))}
                            disabled={isSaving}
                            aria-label="Remove representative"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {method === "percentage" && (
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="text-muted-foreground">Total Allocation</span>
                    <Badge
                      variant={totalPercentage === 100 ? "default" : "destructive"}
                      className="text-[10px]"
                    >
                      {totalPercentage}% / 100%
                    </Badge>
                  </div>
                )}
              </div>
            )}

            {feedback && (
              <Alert variant={feedback.type === "error" ? "destructive" : "default"}>
                {feedback.type === "error" ? (
                  <AlertTriangle className="h-4 w-4" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                )}
                <AlertDescription className="text-xs">{feedback.text}</AlertDescription>
              </Alert>
            )}

            {canManage && canEditFields && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                {!isGlobal ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs gap-1"
                    disabled={isSaving}
                    onClick={() => {
                      setMode("inherit");
                      void handleSave("inherit");
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset to Inherit</span>
                  </Button>
                ) : (
                  <div />
                )}

                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-xs gap-1.5"
                  disabled={
                    isSaving ||
                    (method === "percentage" && totalPercentage !== 100) ||
                    (method === "single" && rules.length !== 1)
                  }
                  onClick={() => void handleSave("override")}
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{isSaving ? "Saving..." : "Save changes"}</span>
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
