import * as React from "react";
import { checkPermission } from "@/features/auth/services/authorization.service";

export const dynamic = "force-dynamic";

export default async function AdvertisingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Enforce server-side authorization: accessible only to users with advertising:view
  await checkPermission("advertising:view");

  return (
    <div className="flex flex-col min-h-full space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
      {children}
    </div>
  );
}
