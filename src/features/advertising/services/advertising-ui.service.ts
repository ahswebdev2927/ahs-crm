import { db } from "@/db";
import { count, eq, sql, and, desc, or, like } from "drizzle-orm";
import {
  adIncomingLeads,
  adCampaigns,
  adPlatformConnections,
  leads,
  users,
  roles,
} from "@/db/schema";
import type { IncomingLeadQueryInput } from "../schemas/advertising.schema";
import { metaConnectionMetadataSchema } from "../schemas/meta-oauth.schema";
import { googleConnectionMetadataSchema } from "../schemas/google-oauth.schema";
import { findConnectedMetaAssetsSummary } from "../repositories/meta-asset.repository";
import { findConnectedGoogleAccountsSummary } from "../repositories/google-account.repository";
import { getMetaWebhookStatusSummary } from "../repositories/meta-webhook.repository";
import { getMetaIntegrationHealthSnapshot } from "../repositories/meta-recovery.repository";
import { isMetaWebhookConfigured } from "./meta-webhook.service";

export interface AdvertisingOverviewMetrics {
  totalIncoming: number;
  totalProcessed: number;
  totalDuplicates: number;
  totalFailed: number;
  unassignedLeads: number;
  platformBreakdown: {
    meta: number;
    google: number;
    csv: number;
    excel: number;
  };
  totalCampaigns: number;
  activeConnections: number;
}

/**
 * Aggregates high-level KPIs for the Advertising Overview dashboard.
 */
export async function getAdvertisingOverviewMetrics(): Promise<AdvertisingOverviewMetrics> {
  const [incomingStats] = await db
    .select({
      total: count(),
      processed: sql<number>`sum(case when ${adIncomingLeads.status} = 'processed' then 1 else 0 end)`,
      duplicates: sql<number>`sum(case when ${adIncomingLeads.status} = 'duplicate_detected' then 1 else 0 end)`,
      failed: sql<number>`sum(case when ${adIncomingLeads.status} = 'failed' then 1 else 0 end)`,
      metaCount: sql<number>`sum(case when ${adIncomingLeads.platform} = 'meta' then 1 else 0 end)`,
      googleCount: sql<number>`sum(case when ${adIncomingLeads.platform} = 'google' then 1 else 0 end)`,
      csvCount: sql<number>`sum(case when ${adIncomingLeads.platform} = 'csv' then 1 else 0 end)`,
      excelCount: sql<number>`sum(case when ${adIncomingLeads.platform} = 'excel' then 1 else 0 end)`,
    })
    .from(adIncomingLeads);

  const [campaignStats] = await db
    .select({ totalCampaigns: count() })
    .from(adCampaigns);

  const [connectionStats] = await db
    .select({
      active: sql<number>`sum(case when ${adPlatformConnections.status} = 'connected' then 1 else 0 end)`,
    })
    .from(adPlatformConnections);

  const [unassignedStats] = await db
    .select({
      unassigned: count(),
    })
    .from(leads)
    .where(and(eq(leads.status, "active"), sql`${leads.ownerId} is null`));

  return {
    totalIncoming: incomingStats?.total ?? 0,
    totalProcessed: Number(incomingStats?.processed ?? 0),
    totalDuplicates: Number(incomingStats?.duplicates ?? 0),
    totalFailed: Number(incomingStats?.failed ?? 0),
    unassignedLeads: unassignedStats?.unassigned ?? 0,
    platformBreakdown: {
      meta: Number(incomingStats?.metaCount ?? 0),
      google: Number(incomingStats?.googleCount ?? 0),
      csv: Number(incomingStats?.csvCount ?? 0),
      excel: Number(incomingStats?.excelCount ?? 0),
    },
    totalCampaigns: campaignStats?.totalCampaigns ?? 0,
    activeConnections: Number(connectionStats?.active ?? 0),
  };
}

/**
 * Retrieves paginated incoming leads matching filter conditions.
 */
export async function getIncomingLeadsPaginated(params: IncomingLeadQueryInput) {
  const page = params.page ?? 1;
  const limit = params.limit ?? 20;
  const offset = (page - 1) * limit;

  const conditions = [];

  if (params.platform) {
    conditions.push(eq(adIncomingLeads.platform, params.platform));
  }

  if (params.status) {
    conditions.push(eq(adIncomingLeads.status, params.status));
  }

  if (params.campaignId) {
    conditions.push(eq(adIncomingLeads.campaignId, params.campaignId));
  }

  if (params.search && params.search.trim() !== "") {
    const pattern = `%${params.search.trim()}%`;
    conditions.push(
      or(
        like(adIncomingLeads.externalLeadId, pattern),
        like(adIncomingLeads.rawPayload, pattern),
        like(adIncomingLeads.normalizedPayload, pattern)
      )
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRes] = await db
    .select({ total: count() })
    .from(adIncomingLeads)
    .where(whereClause);

  const total = totalRes?.total ?? 0;

  const rows = await db
    .select({
      incomingLead: adIncomingLeads,
      crmLead: {
        id: leads.id,
        name: leads.name,
        company: leads.company,
        phone: leads.phone,
        email: leads.email,
        status: leads.status,
      },
    })
    .from(adIncomingLeads)
    .leftJoin(leads, eq(adIncomingLeads.crmLeadId, leads.id))
    .where(whereClause)
    .orderBy(desc(adIncomingLeads.createdAt))
    .limit(limit)
    .offset(offset);

  return {
    items: rows.map((r) => {
      let parsed = null;
      try {
        if (r.incomingLead.normalizedPayload) {
          parsed = JSON.parse(r.incomingLead.normalizedPayload);
        }
      } catch {}

      return {
        ...r.incomingLead,
        leadDetails: parsed,
        crmLead: r.crmLead?.id ? r.crmLead : null,
      };
    }),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    },
  };
}

/**
 * Retrieves all active campaigns across providers.
 */
export async function getCampaignsList() {
  return await db
    .select()
    .from(adCampaigns)
    .orderBy(desc(adCampaigns.createdAt));
}

/**
 * Retrieves eligible active sales representatives for assignment rule allocation.
 */
export async function getEligibleSalesReps() {
  return await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      roleName: roles.name,
      roleCode: roles.code,
    })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(
      and(
        eq(users.status, "active"),
        or(
          eq(roles.code, "sales_manager"),
          eq(roles.code, "inside_sales"),
          eq(roles.code, "field_sales"),
          eq(roles.code, "super_admin")
        )
      )
    )
    .orderBy(users.name);
}

/**
 * Retrieves connected platforms status with safe, non-secret metadata.
 * Never selects or returns accessToken or refreshToken.
 */
export async function getPlatformConnectionsList() {
  const rows = await db
    .select({
      id: adPlatformConnections.id,
      platform: adPlatformConnections.platform,
      ownershipType: adPlatformConnections.ownershipType,
      customerId: adPlatformConnections.customerId,
      name: adPlatformConnections.name,
      status: adPlatformConnections.status,
      tokenExpiresAt: adPlatformConnections.tokenExpiresAt,
      errorMessage: adPlatformConnections.errorMessage,
      metadata: adPlatformConnections.metadata,
      createdAt: adPlatformConnections.createdAt,
      updatedAt: adPlatformConnections.updatedAt,
      connectedByName: users.name,
    })
    .from(adPlatformConnections)
    .leftJoin(users, eq(adPlatformConnections.connectedById, users.id))
    .orderBy(adPlatformConnections.platform);

  const ahsScope = { ownershipType: "ahs" as const, customerId: null };
  const [ahsMetaSummary, ahsGoogleSummary, ahsWebhookSummary, ahsHealthSnapshot] =
    await Promise.all([
      findConnectedMetaAssetsSummary(ahsScope),
      findConnectedGoogleAccountsSummary(ahsScope),
      getMetaWebhookStatusSummary(ahsScope, isMetaWebhookConfigured()),
      getMetaIntegrationHealthSnapshot(ahsScope),
    ]);

  const ahsHealthSummary = ahsHealthSnapshot.connection
    ? {
        healthState: ahsHealthSnapshot.connection.healthState,
        failedJobsCount: ahsHealthSnapshot.jobs.recentFailedJobs.length,
        failedLeadsCount: ahsHealthSnapshot.leads.failedCount,
        lastSyncAt:
          ahsHealthSnapshot.sync.lastReconciliationAt ??
          ahsHealthSnapshot.sync.lastMetadataSyncAt,
      }
    : null;

  return rows.map(({ metadata: rawMetadata, ...rest }) => {
    let safeMeta: {
      metaUserName: string;
      grantedScopes: string[];
      dataAccessExpiresAt: number | null;
    } | null = null;

    let safeGoogle: {
      mccCustomerId: string;
      mccDescriptiveName: string | null;
      mccVerifiedAt: number | null;
      mccVerificationError: string | null;
      googleUserEmail: string | null;
      grantedScopes: string[];
      hasRefreshToken: boolean;
      lastTokenRefreshAt: number | null;
      lastHealthCheckAt: number | null;
    } | null = null;

    if (rawMetadata) {
      try {
        const parsedJson = JSON.parse(rawMetadata);
        if (rest.platform === "meta") {
          const parsed = metaConnectionMetadataSchema.safeParse(parsedJson);
          if (parsed.success) {
            safeMeta = {
              metaUserName: parsed.data.metaUserName,
              grantedScopes: parsed.data.grantedScopes,
              dataAccessExpiresAt: parsed.data.dataAccessExpiresAt,
            };
          }
        } else if (rest.platform === "google") {
          const parsed = googleConnectionMetadataSchema.safeParse(parsedJson);
          if (parsed.success) {
            safeGoogle = {
              mccCustomerId: parsed.data.mccCustomerId,
              mccDescriptiveName: parsed.data.mccDescriptiveName ?? null,
              mccVerifiedAt: parsed.data.mccVerifiedAt ?? null,
              mccVerificationError: parsed.data.mccVerificationError ?? null,
              googleUserEmail: parsed.data.googleUserEmail,
              grantedScopes: parsed.data.grantedScopes,
              hasRefreshToken: parsed.data.hasRefreshToken,
              lastTokenRefreshAt: parsed.data.lastTokenRefreshAt,
              lastHealthCheckAt: parsed.data.lastHealthCheckAt,
            };
          }
        }
      } catch {
        safeMeta = null;
        safeGoogle = null;
      }
    }

    const connectedAssets =
      rest.platform === "meta" && rest.ownershipType === "ahs" && rest.status === "connected"
        ? ahsMetaSummary
        : null;

    const connectedGoogleAccounts =
      rest.platform === "google" && rest.ownershipType === "ahs" && rest.status === "connected"
        ? ahsGoogleSummary
        : null;

    const webhookSummary =
      rest.platform === "meta" && rest.ownershipType === "ahs"
        ? ahsWebhookSummary
        : null;

    const healthSummary =
      rest.platform === "meta" && rest.ownershipType === "ahs"
        ? ahsHealthSummary
        : null;

    return {
      ...rest,
      meta: safeMeta,
      google: safeGoogle,
      connectedAssets,
      connectedGoogleAccounts,
      webhookSummary,
      healthSummary,
    };
  });
}
