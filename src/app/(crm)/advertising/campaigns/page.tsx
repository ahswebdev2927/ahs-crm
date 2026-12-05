import * as React from "react";
import { getSessionUser } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getEligibleSalesReps } from "@/features/advertising/services/advertising-ui.service";
import {
  getMetaAdvertisingHierarchy,
  getMetaSyncStatus,
} from "@/features/advertising/services/meta-sync.service";
import { CampaignsWorkspace } from "@/features/advertising/components/campaigns-workspace";

export const dynamic = "force-dynamic";

export default async function CampaignsAndRulesPage() {
  const scope = { ownershipType: "ahs" as const, customerId: null };

  const [user, hierarchy, syncStatus, reps] = await Promise.all([
    getSessionUser(),
    getMetaAdvertisingHierarchy(scope),
    getMetaSyncStatus(scope),
    getEligibleSalesReps(),
  ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  return (
    <CampaignsWorkspace
      initialHierarchy={hierarchy}
      initialSyncStatus={syncStatus}
      reps={reps}
      canManage={canManage}
    />
  );
}
