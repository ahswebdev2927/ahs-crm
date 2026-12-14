"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getAdvertisingHierarchyAction,
  getGoogleAdvertisingHierarchyAction,
} from "../actions/advertising.actions";
import type { MetaAdvertisingHierarchyDto } from "../repositories/meta-sync.repository";
import type { MetaSyncStatusDto } from "../services/meta-sync.service";
import type { GoogleAdvertisingHierarchyDto } from "../repositories/google-sync.repository";
import type { GoogleSyncStatusDto } from "../services/google-sync.service";
import type { SelectedAssignmentTarget } from "../types";
import { MetaHierarchySyncPanel } from "./meta-hierarchy-sync-panel";
import { GoogleHierarchySyncPanel } from "./google-hierarchy-sync-panel";
import {
  ContextualAssignmentPanel,
  type EligibleRepItem,
} from "./contextual-assignment-panel";

type CampaignPlatformTab = "meta" | "google";

function normalizePlatformTab(raw: string | null): CampaignPlatformTab {
  return raw === "google" ? "google" : "meta";
}

interface CampaignsWorkspaceProps {
  initialHierarchy: MetaAdvertisingHierarchyDto;
  initialSyncStatus: MetaSyncStatusDto;
  initialGoogleHierarchy: GoogleAdvertisingHierarchyDto;
  initialGoogleSyncStatus: GoogleSyncStatusDto;
  reps: EligibleRepItem[];
  canManage: boolean;
}

export function CampaignsWorkspace({
  initialHierarchy,
  initialSyncStatus,
  initialGoogleHierarchy,
  initialGoogleSyncStatus,
  reps,
  canManage,
}: CampaignsWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activePlatform = normalizePlatformTab(searchParams.get("platform"));

  const [metaHierarchy, setMetaHierarchy] = React.useState(initialHierarchy);
  const [metaSyncStatus, setMetaSyncStatus] = React.useState(initialSyncStatus);
  const [googleHierarchy, setGoogleHierarchy] = React.useState(initialGoogleHierarchy);
  const [googleSyncStatus, setGoogleSyncStatus] = React.useState(initialGoogleSyncStatus);
  const [selectedTarget, setSelectedTarget] = React.useState<SelectedAssignmentTarget>({
    type: "global",
  });

  const handlePlatformChange = React.useCallback(
    (nextValue: string) => {
      const nextPlatform = normalizePlatformTab(nextValue);
      if (nextPlatform === activePlatform) return;
      setSelectedTarget({ type: "global" });
      const params = new URLSearchParams(searchParams.toString());
      params.set("platform", nextPlatform);
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [activePlatform, pathname, router, searchParams]
  );

  const refreshMetaHierarchy = React.useCallback(async () => {
    const next = await getAdvertisingHierarchyAction();
    setMetaHierarchy(next.hierarchy);
    setMetaSyncStatus(next.syncStatus);
  }, []);

  const refreshGoogleHierarchy = React.useCallback(async () => {
    const next = await getGoogleAdvertisingHierarchyAction();
    setGoogleHierarchy(next.hierarchy);
    setGoogleSyncStatus(next.syncStatus);
  }, []);

  const refreshActiveHierarchy = React.useCallback(async () => {
    if (activePlatform === "google") {
      await refreshGoogleHierarchy();
    } else {
      await refreshMetaHierarchy();
    }
  }, [activePlatform, refreshGoogleHierarchy, refreshMetaHierarchy]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-7 space-y-4">
        <Tabs
          value={activePlatform}
          onValueChange={(value) => handlePlatformChange(String(value))}
          className="space-y-4"
        >
          <div className="border-b border-border/80 overflow-x-auto no-scrollbar">
            <TabsList variant="line" className="h-10 gap-2 sm:gap-4 px-0">
              <TabsTrigger value="meta" className="text-xs sm:text-sm px-2.5 py-2">
                Meta Ads
              </TabsTrigger>
              <TabsTrigger value="google" className="text-xs sm:text-sm px-2.5 py-2">
                Google Ads
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="meta" className="mt-0">
            <MetaHierarchySyncPanel
              hierarchy={metaHierarchy}
              syncStatus={metaSyncStatus}
              selectedTarget={selectedTarget}
              onSelectTarget={setSelectedTarget}
              onSyncCompleted={refreshMetaHierarchy}
              canManage={canManage}
            />
          </TabsContent>

          <TabsContent value="google" className="mt-0">
            <GoogleHierarchySyncPanel
              hierarchy={googleHierarchy}
              syncStatus={googleSyncStatus}
              selectedTarget={selectedTarget}
              onSelectTarget={setSelectedTarget}
              onSyncCompleted={refreshGoogleHierarchy}
              canManage={canManage}
              manageAccountsHref="/advertising/integrations/google"
            />
          </TabsContent>
        </Tabs>
      </div>

      <div className="lg:col-span-5">
        <ContextualAssignmentPanel
          selectedTarget={selectedTarget}
          onSelectTarget={setSelectedTarget}
          reps={reps}
          canManage={canManage}
          onRulesChanged={refreshActiveHierarchy}
        />
      </div>
    </div>
  );
}
