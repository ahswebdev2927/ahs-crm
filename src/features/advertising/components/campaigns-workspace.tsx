"use client";

import * as React from "react";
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

interface CampaignsWorkspaceProps {
  initialHierarchy: MetaAdvertisingHierarchyDto;
  initialSyncStatus: MetaSyncStatusDto;
  reps: EligibleRepItem[];
  canManage: boolean;
}

export function CampaignsWorkspace({
  initialHierarchy,
  initialSyncStatus,
  reps,
  canManage,
}: CampaignsWorkspaceProps) {
  const [hierarchy, setHierarchy] = React.useState(initialHierarchy);
  const [syncStatus, setSyncStatus] = React.useState(initialSyncStatus);
  const [selectedTarget, setSelectedTarget] = React.useState<SelectedAssignmentTarget>({
    type: "global",
  });

  const refreshHierarchy = React.useCallback(async () => {
    const next = await getAdvertisingHierarchyAction();
    setHierarchy(next.hierarchy);
    setSyncStatus(next.syncStatus);
  }, []);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-7 space-y-4">
        <MetaHierarchySyncPanel
          hierarchy={hierarchy}
          syncStatus={syncStatus}
          selectedTarget={selectedTarget}
          onSelectTarget={setSelectedTarget}
          onSyncCompleted={refreshHierarchy}
          canManage={canManage}
        />
      </div>

      <div className="lg:col-span-5">
        <ContextualAssignmentPanel
          selectedTarget={selectedTarget}
          onSelectTarget={setSelectedTarget}
          reps={reps}
          canManage={canManage}
          onRulesChanged={refreshHierarchy}
        />
      </div>
    </div>
  );
}
