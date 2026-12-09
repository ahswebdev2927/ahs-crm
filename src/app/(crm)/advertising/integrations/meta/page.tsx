import * as React from "react";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { findMetaConnection } from "@/features/advertising/repositories/meta-connection.repository";
import { findConnectedMetaAssetsSummary } from "@/features/advertising/repositories/meta-asset.repository";
import { getMetaWebhookStatusSummary } from "@/features/advertising/repositories/meta-webhook.repository";
import { isMetaWebhookConfigured } from "@/features/advertising/services/meta-webhook.service";
import { getMetaConnectionHealth } from "@/features/advertising/services/meta-recovery.service";
import { metaConnectionMetadataSchema } from "@/features/advertising/schemas/meta-oauth.schema";
import { MetaIntegrationWorkspace } from "@/features/advertising/components/meta-integration-workspace";
import { getSessionUser } from "@/features/auth/services/authorization.service";

export const dynamic = "force-dynamic";

export default async function MetaIntegrationPage() {
  const ahsScope = { ownershipType: "ahs" as const, customerId: null };

  const [user, connection, health, connectedAssets, webhookSummary] = await Promise.all([
    getSessionUser(),
    findMetaConnection(ahsScope),
    getMetaConnectionHealth({ ownershipType: "ahs" }),
    findConnectedMetaAssetsSummary(ahsScope),
    getMetaWebhookStatusSummary(ahsScope, isMetaWebhookConfigured()),
  ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  let metaUserName: string | null = null;
  if (connection?.metadata) {
    try {
      const parsed = metaConnectionMetadataSchema.safeParse(JSON.parse(connection.metadata));
      if (parsed.success) {
        metaUserName = parsed.data.metaUserName;
      }
    } catch {
      metaUserName = null;
    }
  }

  const initialStatus = connection?.status ?? "missing";

  return (
    <MetaIntegrationWorkspace
      initialHealth={health}
      initialConnectionStatus={initialStatus}
      initialConnectedAssets={connectedAssets}
      initialWebhookSummary={webhookSummary}
      metaUserName={metaUserName}
      canManage={canManage}
    />
  );
}
