"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ExternalLink, Sliders } from "lucide-react";
import { getAdvertisingHierarchyAction } from "../actions/advertising.actions";
import type { MetaAdvertisingHierarchyDto } from "../repositories/meta-sync.repository";
import type { MetaSyncStatusDto } from "../services/meta-sync.service";
import {
  MetaHierarchySyncPanel,
  type SelectedAssignmentTarget,
} from "./meta-hierarchy-sync-panel";
import {
  ContextualAssignmentPanel,
  type EligibleRepItem,
} from "./contextual-assignment-panel";

interface MetaCampaignsTabProps {
  initialHierarchy: MetaAdvertisingHierarchyDto;
  initialSyncStatus: MetaSyncStatusDto;
  reps: EligibleRepItem[];
  canManage: boolean;
}

export function MetaCampaignsTab({
  initialHierarchy,
  initialSyncStatus,
  reps,
  canManage,
}: MetaCampaignsTabProps) {
  const [hierarchy, setHierarchy] = React.useState(initialHierarchy);
  const [syncStatus, setSyncStatus] = React.useState(initialSyncStatus);
  const [selectedTarget, setSelectedTarget] = React.useState<SelectedAssignmentTarget>({
    type: "global",
  });
  const [rulesDrawerOpen, setRulesDrawerOpen] = React.useState(false);

  const refreshHierarchy = React.useCallback(async () => {
    const next = await getAdvertisingHierarchyAction();
    setHierarchy(next.hierarchy);
    setSyncStatus(next.syncStatus);
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight">
            Synchronized Campaigns &amp; Hierarchy
          </h2>
          <p className="text-xs text-muted-foreground">
            Browse Ad Accounts, Campaigns, Ad Sets, and Ads synced from Meta.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5"
            onClick={() => setRulesDrawerOpen(true)}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>Manage Assignment Rules</span>
          </Button>
          <Link href="/advertising/campaigns">
            <Button type="button" variant="ghost" size="sm" className="text-xs gap-1.5">
              <span>Full Campaigns Page</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      <MetaHierarchySyncPanel
        hierarchy={hierarchy}
        syncStatus={syncStatus}
        selectedTarget={selectedTarget}
        onSelectTarget={(target) => {
          setSelectedTarget(target);
          setRulesDrawerOpen(true);
        }}
        onSyncCompleted={refreshHierarchy}
        canManage={canManage}
      />

      <Sheet open={rulesDrawerOpen} onOpenChange={setRulesDrawerOpen}>
        <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto p-0">
          <SheetHeader className="border-b border-border/80 p-4">
            <SheetTitle className="text-base">Lead Assignment Rules</SheetTitle>
            <SheetDescription className="text-xs">
              Configure routing rules for the selected campaign, ad, or global Meta intake.
            </SheetDescription>
          </SheetHeader>
          <div className="p-4">
            <ContextualAssignmentPanel
              selectedTarget={selectedTarget}
              onSelectTarget={setSelectedTarget}
              reps={reps}
              canManage={canManage}
              onRulesChanged={refreshHierarchy}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
