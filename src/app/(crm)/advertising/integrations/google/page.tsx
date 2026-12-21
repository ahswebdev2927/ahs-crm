import * as React from "react";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { getGoogleConnectionHealth } from "@/features/advertising/services/google-oauth.service";
import { findConnectedGoogleAccountsSummary } from "@/features/advertising/repositories/google-account.repository";
import {
  getGoogleAdvertisingHierarchy,
  getGoogleSyncStatus,
} from "@/features/advertising/services/google-sync.service";
import { getGoogleWebhookStatus } from "@/features/advertising/services/google-webhook.service";
import { GoogleAccountsWorkspace } from "@/features/advertising/components/google-accounts-workspace";
import { getSessionUser } from "@/features/auth/services/authorization.service";
import { isGoogleMockModeEnabled } from "@/features/advertising/services/__mocks__/google-mock-config";

export const dynamic = "force-dynamic";

export default async function GoogleIntegrationPage() {
  const ahsScope = { ownershipType: "ahs" as const, customerId: null };

  const [user, health, connectedSummary, initialHierarchy, initialSyncStatus, initialWebhookStatus] =
    await Promise.all([
      getSessionUser(),
      getGoogleConnectionHealth(ahsScope),
      findConnectedGoogleAccountsSummary(ahsScope),
      getGoogleAdvertisingHierarchy(ahsScope),
      getGoogleSyncStatus(ahsScope),
      getGoogleWebhookStatus(),
    ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );
  const isMockMode = isGoogleMockModeEnabled();
  const isSuperAdmin = user?.role.code === "super_admin";

  return (
    <React.Suspense
      fallback={
        <div className="rounded-lg border border-border/80 bg-muted/10 p-8 text-center text-xs text-muted-foreground">
          Loading Google Ads MCC workspace...
        </div>
      }
    >
      <GoogleAccountsWorkspace
        health={health}
        connectedSummary={connectedSummary}
        initialHierarchy={initialHierarchy}
        initialSyncStatus={initialSyncStatus}
        initialWebhookStatus={initialWebhookStatus}
        canManage={canManage}
        isMockMode={isMockMode}
        isSuperAdmin={isSuperAdmin}
      />
    </React.Suspense>
  );
}
