import * as React from "react";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { findMetaConnection } from "@/features/advertising/repositories/meta-connection.repository";
import { findConnectedMetaAssetsSummary } from "@/features/advertising/repositories/meta-asset.repository";
import { getMetaWebhookStatusSummary } from "@/features/advertising/repositories/meta-webhook.repository";
import { isMetaWebhookConfigured } from "@/features/advertising/services/meta-webhook.service";
import { getMetaConnectionHealth } from "@/features/advertising/services/meta-recovery.service";
import { getEligibleSalesReps } from "@/features/advertising/services/advertising-ui.service";
import {
  getMetaAdvertisingHierarchy,
  getMetaSyncStatus,
} from "@/features/advertising/services/meta-sync.service";
import { metaConnectionMetadataSchema } from "@/features/advertising/schemas/meta-oauth.schema";
import { MetaIntegrationWorkspace } from "@/features/advertising/components/meta-integration-workspace";
import { isMetaMockModeEnabled } from "@/features/advertising/services/__mocks__/meta-mock-config";
import { getSessionUser } from "@/features/auth/services/authorization.service";

export const dynamic = "force-dynamic";

export default async function MetaIntegrationPage() {
  const ahsScope = { ownershipType: "ahs" as const, customerId: null };

  const [
    user,
    connection,
    health,
    connectedAssets,
    webhookSummary,
    hierarchy,
    syncStatus,
    reps,
  ] = await Promise.all([
    getSessionUser(),
    findMetaConnection(ahsScope),
    getMetaConnectionHealth({ ownershipType: "ahs" }),
    findConnectedMetaAssetsSummary(ahsScope),
    getMetaWebhookStatusSummary(ahsScope, isMetaWebhookConfigured()),
    getMetaAdvertisingHierarchy(ahsScope),
    getMetaSyncStatus(ahsScope),
    getEligibleSalesReps(),
  ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  let metaUserName: string | null = null;
  let isMockConnection = false;
  if (connection?.metadata) {
    try {
      const parsed = metaConnectionMetadataSchema.safeParse(JSON.parse(connection.metadata));
      if (parsed.success) {
        metaUserName = parsed.data.metaUserName;
        isMockConnection = Boolean(parsed.data.isMock);
      }
    } catch {
      metaUserName = null;
    }
  }

  const isMockMode = isMetaMockModeEnabled();
  const isSuperAdmin = user?.role.code === "super_admin";

  const initialStatus = connection?.status ?? "missing";

  return (
    <React.Suspense
      fallback={
        <div className="rounded-lg border border-border/80 bg-muted/10 p-8 text-center text-xs text-muted-foreground">
          Loading Meta integration workspace...
        </div>
      }
    >
      <MetaIntegrationWorkspace
        initialHealth={health}
        initialConnectionStatus={initialStatus}
        initialConnectedAssets={connectedAssets}
        initialWebhookSummary={webhookSummary}
        initialHierarchy={hierarchy}
        initialSyncStatus={syncStatus}
        reps={reps}
        metaUserName={metaUserName}
        canManage={canManage}
        isMockMode={isMockMode}
        isSuperAdmin={isSuperAdmin}
        isMockConnection={isMockConnection}
      />
    </React.Suspense>
  );
}
