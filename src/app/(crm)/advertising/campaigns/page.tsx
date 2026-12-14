import * as React from "react";
import { getSessionUser } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getEligibleSalesReps } from "@/features/advertising/services/advertising-ui.service";
import {
  getMetaAdvertisingHierarchy,
  getMetaSyncStatus,
} from "@/features/advertising/services/meta-sync.service";
import {
  getGoogleAdvertisingHierarchy,
  getGoogleSyncStatus,
} from "@/features/advertising/services/google-sync.service";
import { CampaignsWorkspace } from "@/features/advertising/components/campaigns-workspace";

export const dynamic = "force-dynamic";

export default async function CampaignsAndRulesPage() {
  const scope = { ownershipType: "ahs" as const, customerId: null };

  const [user, hierarchy, syncStatus, googleHierarchy, googleSyncStatus, reps] =
    await Promise.all([
      getSessionUser(),
      getMetaAdvertisingHierarchy(scope),
      getMetaSyncStatus(scope),
      getGoogleAdvertisingHierarchy(scope),
      getGoogleSyncStatus(scope),
      getEligibleSalesReps(),
    ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  return (
    <React.Suspense
      fallback={
        <div className="rounded-lg border border-border/80 bg-muted/10 p-8 text-center text-xs text-muted-foreground">
          Loading campaigns and assignment rules...
        </div>
      }
    >
      <CampaignsWorkspace
        initialHierarchy={hierarchy}
        initialSyncStatus={syncStatus}
        initialGoogleHierarchy={googleHierarchy}
        initialGoogleSyncStatus={googleSyncStatus}
        reps={reps}
        canManage={canManage}
      />
    </React.Suspense>
  );
}
