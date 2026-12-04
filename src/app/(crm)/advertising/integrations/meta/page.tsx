import * as React from "react";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { findMetaConnection } from "@/features/advertising/repositories/meta-connection.repository";
import { MetaAssetsManager } from "@/features/advertising/components/meta-assets-manager";
import { getSessionUser } from "@/features/auth/services/authorization.service";

export default async function MetaAssetsPage() {
  const [user, connection] = await Promise.all([
    getSessionUser(),
    findMetaConnection({ ownershipType: "ahs", customerId: null }),
  ]);

  const canManage = Boolean(
    user &&
      (user.role.code === "super_admin" ||
        user.permissions.includes(ADVERTISING_PERMISSIONS.MANAGE))
  );

  const initialStatus = connection?.status ?? "missing";

  return (
    <MetaAssetsManager
      initialConnectionStatus={initialStatus}
      canManage={canManage}
    />
  );
}
