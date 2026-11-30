import { db, type DbExecutor } from "@/db";
import { eq, and, sql } from "drizzle-orm";
import {
  leads,
  users,
  roles,
  adIncomingLeads,
  adPlatformConnections,
  leadStages,
  activities,
} from "@/db/schema";
import { logger, logBusinessMutation } from "@/lib/logger";
import { CacheService, CACHE_TAGS } from "@/lib/cache/cache.service";
import { logSystemEvent } from "@/features/activities/services/activity.service";
import { recordAuditLog } from "@/features/audit/services/audit.service";
import { sendNotification } from "@/features/notifications/services/notification.service";
import { createLeadRecord } from "@/features/leads/repositories/lead.repository";
import { DEFAULT_PIPELINE_STAGE_ID, DEFAULT_PIPELINE_STAGE_CODE } from "../constants";
import type {
  NormalizedLead,
  IntakeOptions,
  IntakeResult,
} from "../types";
import { normalizeLeadPayload } from "./lead-normalizer.service";
import { checkDuplicate } from "./lead-deduplication.service";
import { resolveLeadOwner } from "./lead-assignment.service";

/**
 * Resolves the user to attribute as createdById for automated lead intake.
 */
async function resolveCreatorId(
  connectionId?: string | null,
  explicitCreatorId?: string | null,
  executor: DbExecutor = db
): Promise<string> {
  if (explicitCreatorId) {
    const user = await executor
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, explicitCreatorId), eq(users.status, "active")))
      .get();
    if (user) return user.id;
  }

  if (connectionId) {
    const conn = await executor
      .select({ connectedById: adPlatformConnections.connectedById })
      .from(adPlatformConnections)
      .where(eq(adPlatformConnections.id, connectionId))
      .get();
    if (conn?.connectedById) return conn.connectedById;
  }

  // Fallback to active super_admin
  const admin = await executor
    .select({ id: users.id })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(roles.code, "super_admin"), eq(users.status, "active")))
    .get();

  if (admin?.id) return admin.id;

  // Fallback to first active user in the system
  const firstUser = await executor
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, "active"))
    .get();

  return firstUser?.id || "system";
}

/**
 * Resolves the initial default pipeline stage ID (usually 'New Lead' stage, ID 1).
 */
async function resolveInitialStageId(executor: DbExecutor = db): Promise<number> {
  const initialStage = await executor
    .select({ id: leadStages.id })
    .from(leadStages)
    .where(eq(leadStages.code, DEFAULT_PIPELINE_STAGE_CODE))
    .get();

  return initialStage?.id ?? DEFAULT_PIPELINE_STAGE_ID;
}

/**
 * Shared Lead Intake Service
 * Central intake pipeline for CSV, Excel, Meta Ads, and Google Ads leads.
 */
export async function ingestLead(
  rawPayload: Record<string, unknown>,
  options: IntakeOptions
): Promise<IntakeResult> {
  const executor: DbExecutor = options.tx ?? db;
  const isExternalTx = Boolean(options.tx);
  const incomingLeadId = crypto.randomUUID();
  const now = new Date();

  // 1. Normalize Lead
  const normalizedLead: NormalizedLead = normalizeLeadPayload(rawPayload, options.platform);

  // Allow options to override campaign identifiers if provided explicitly
  if (options.campaignId) normalizedLead.campaignId = options.campaignId;
  if (options.externalLeadId) normalizedLead.externalLeadId = options.externalLeadId;

  const rawJson = JSON.stringify(rawPayload);
  const normalizedJson = JSON.stringify(normalizedLead);

  // 2. Insert incoming lead audit record as "pending"
  await executor.insert(adIncomingLeads).values({
    id: incomingLeadId,
    platform: options.platform,
    connectionId: options.connectionId ?? null,
    accountId: options.accountId ?? null,
    campaignId: options.campaignId ?? null,
    externalLeadId: normalizedLead.externalLeadId ?? null,
    rawPayload: rawJson,
    normalizedPayload: normalizedJson,
    status: "pending",
    createdAt: now,
  });

  // 3. Resolve Creator User ID
  const creatorId = await resolveCreatorId(options.connectionId, options.creatorId, executor);

  // 4. Duplicate Detection (pass incomingLeadId to exclude self-match)
  const duplicateCheck = await checkDuplicate(normalizedLead, incomingLeadId, executor);

  if (duplicateCheck.isDuplicate) {
    const existingCrmLeadId = duplicateCheck.existingLeadId ?? null;

    // Update ad_incoming_leads to duplicate_detected
    await executor
      .update(adIncomingLeads)
      .set({
        status: "duplicate_detected",
        duplicateOfLeadId: existingCrmLeadId,
        processedAt: now,
      })
      .where(eq(adIncomingLeads.id, incomingLeadId));

    // If an existing CRM lead was matched, append a system activity event to its timeline
    // Guard against duplicate repeat-inquiry activity for the same logical importRowId
    if (existingCrmLeadId) {
      let alreadyLoggedForRow = false;
      if (options.importRowId) {
        const existingActivity = await executor
          .select({ id: activities.id })
          .from(activities)
          .where(
            and(
              eq(activities.leadId, existingCrmLeadId),
              sql`json_extract(${activities.metadata}, '$.importRowId') = ${options.importRowId}`
            )
          )
          .get();
        alreadyLoggedForRow = Boolean(existingActivity);
      }

      if (!alreadyLoggedForRow) {
        const sourceDesc = options.sourceLabel || `${options.platform.toUpperCase()} Lead`;
        await logSystemEvent({
          leadId: existingCrmLeadId,
          userId: creatorId,
          type: "lead_created",
          subject: `New inquiry from ${sourceDesc}`,
          description: `Repeat lead inquiry received via ${options.platform}. Duplicate matched by ${duplicateCheck.matchedField}.`,
          metadata: {
            platform: options.platform,
            externalLeadId: normalizedLead.externalLeadId,
            matchedField: duplicateCheck.matchedField,
            incomingLeadId,
            ...(options.importRowId ? { importRowId: options.importRowId } : {}),
          },
          tx: options.tx,
        });
      }
    }

    return {
      status: "duplicate_detected",
      incomingLeadId,
      crmLeadId: null,
      assignedOwnerId: null,
      isDuplicate: true,
      duplicateOfLeadId: existingCrmLeadId,
    };
  }

  // 5. Assignment Resolution
  const resolvedAssignment = await resolveLeadOwner(options.campaignId, executor);
  const assignedOwnerId = resolvedAssignment.userId; // string or null

  // 6. Stage Resolution
  const stageId = await resolveInitialStageId(executor);

  // 7. Compose Source String
  const rawSource =
    typeof rawPayload.source === "string" && rawPayload.source.trim() !== ""
      ? rawPayload.source.trim()
      : null;
  const sourceLabel =
    options.sourceLabel ||
    rawSource ||
    (normalizedLead.campaignName
      ? `${options.platform === "meta" ? "Meta Ads" : options.platform === "google" ? "Google Ads" : options.platform.toUpperCase()}: ${normalizedLead.campaignName}`
      : `${options.platform === "meta" ? "Meta Ads" : options.platform === "google" ? "Google Ads" : options.platform.toUpperCase()}`);

  // 8. Create Canonical CRM Lead
  try {
    const createdLead = await createLeadRecord(
      {
        name: normalizedLead.name,
        company: normalizedLead.company,
        phone: normalizedLead.phone,
        email: normalizedLead.email,
        source: sourceLabel,
        requirements: normalizedLead.requirements,
        notes: normalizedLead.notes,
        priority: "medium",
        stageId,
        ownerId: assignedOwnerId,
        createdById: creatorId,
      },
      executor
    );

    // 9. Update ad_incoming_leads to processed
    await executor
      .update(adIncomingLeads)
      .set({
        status: "processed",
        crmLeadId: createdLead.id,
        processedAt: now,
      })
      .where(eq(adIncomingLeads.id, incomingLeadId));

    // 10. Log System Activity Event on the new lead (participates in tx when provided)
    await logSystemEvent({
      leadId: createdLead.id,
      userId: creatorId,
      type: "lead_created",
      subject: `Lead created from ${sourceLabel}`,
      description: `Inbound lead captured via ${options.platform}${assignedOwnerId ? ` and assigned` : ` (unassigned)`}`,
      metadata: {
        platform: options.platform,
        campaignId: options.campaignId,
        campaignName: normalizedLead.campaignName,
        incomingLeadId,
        assignmentMethod: resolvedAssignment.method,
        ...(options.importRowId ? { importRowId: options.importRowId } : {}),
      },
      tx: options.tx,
    });

    const runPostCommitEffects = async () => {
      // 11. Immutable Security Audit Trail
      await recordAuditLog({
        userId: creatorId,
        action: "lead:created",
        entityType: "lead",
        entityId: createdLead.id,
        newData: {
          name: createdLead.name,
          company: createdLead.company,
          email: createdLead.email,
          phone: createdLead.phone,
          source: sourceLabel,
          ownerId: assignedOwnerId,
          incomingLeadId,
          platform: options.platform,
        },
      }).catch((err) => {
        logger.warn({ err, leadId: createdLead.id }, "Post-commit audit log failed");
      });

      // 12. Structured Mutation Log
      logBusinessMutation({
        action: "lead:created",
        entity: "leads",
        entityId: createdLead.id,
        actorId: creatorId,
        metadata: {
          platform: options.platform,
          source: sourceLabel,
          ownerId: assignedOwnerId,
          incomingLeadId,
        },
      });

      // 13. Notify Assigned Salesperson
      if (assignedOwnerId) {
        await sendNotification({
          recipientId: assignedOwnerId,
          title: "New Lead Assigned",
          message: `You have been assigned a new lead: "${createdLead.name}" from ${sourceLabel}.`,
          category: "leads",
          type: "lead:assigned",
          actionUrl: `/sales/leads/${createdLead.id}`,
          referenceId: createdLead.id,
        }).catch((err) => {
          logger.warn({ err, leadId: createdLead.id }, "Post-commit notification failed");
        });
      }

      // 14. Invalidate Dashboard and Pipeline Caches
      const tagsToInvalidate: string[] = [
        CACHE_TAGS.DASHBOARD_BUSINESS,
        CACHE_TAGS.LEAD_STAGES,
      ];
      if (assignedOwnerId) {
        tagsToInvalidate.push(
          CACHE_TAGS.DASHBOARD_USER(assignedOwnerId),
          CACHE_TAGS.PIPELINE_BOARD(assignedOwnerId)
        );
      }
      try {
        CacheService.invalidateTags(tagsToInvalidate);
      } catch (err) {
        logger.warn({ err, leadId: createdLead.id }, "Post-commit cache invalidation failed");
      }
    };

    if (!options.deferSideEffects) {
      await runPostCommitEffects();
    }

    return {
      status: "processed",
      incomingLeadId,
      crmLeadId: createdLead.id,
      assignedOwnerId,
      isDuplicate: false,
      ...(options.deferSideEffects ? { postCommitEffects: runPostCommitEffects } : {}),
    };
  } catch (err: unknown) {
    if (isExternalTx) {
      throw err;
    }

    const errorMsg = err instanceof Error ? err.message : String(err);
    logger.error({ err, incomingLeadId, normalizedLead }, "Failed to persist CRM lead record");

    await db
      .update(adIncomingLeads)
      .set({
        status: "failed",
        errorMessage: errorMsg,
        processedAt: now,
      })
      .where(eq(adIncomingLeads.id, incomingLeadId));

    return {
      status: "failed",
      incomingLeadId,
      crmLeadId: null,
      assignedOwnerId: null,
      isDuplicate: false,
      error: errorMsg,
    };
  }
}

/**
 * Retrieves paginated incoming lead submissions for review.
 */
export async function getIncomingLeads(query: {
  platform?: string;
  status?: string;
  campaignId?: string;
  search?: string;
  page?: number;
  limit?: number;
}) {
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const offset = (page - 1) * limit;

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
    .orderBy(adIncomingLeads.createdAt)
    .limit(limit)
    .offset(offset);

  return {
    items: rows.map((r) => ({
      ...r.incomingLead,
      crmLead: r.crmLead?.id ? r.crmLead : null,
    })),
    page,
    limit,
  };
}
