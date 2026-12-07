import { db, type DbExecutor } from "@/db";
import { eq, and, sql, ne, inArray } from "drizzle-orm";
import { leads, adIncomingLeads } from "@/db/schema";
import type { AdvertisingPlatform, NormalizedLead, DuplicateCheckResult } from "../types";

export interface BatchDuplicateLeadMatch {
  id: string;
  name: string;
}

export interface BatchDuplicateContext {
  phoneToLead: Map<string, BatchDuplicateLeadMatch>;
  emailToLead: Map<string, BatchDuplicateLeadMatch>;
  externalIdToIncoming: Map<string, { id: string; crmLeadId: string | null }>;
}

function buildPhoneVariants(normalizedPhone: string): string[] {
  const trimmed = normalizedPhone.trim();
  if (!trimmed) return [];
  const variants = new Set<string>([trimmed]);
  if (!trimmed.startsWith("+")) {
    variants.add(`+91${trimmed}`);
    variants.add(`91${trimmed}`);
    variants.add(`0${trimmed}`);
  } else if (trimmed.startsWith("+91") && trimmed.length === 13) {
    const local = trimmed.slice(3);
    variants.add(local);
    variants.add(`91${local}`);
    variants.add(`0${local}`);
  }
  return Array.from(variants);
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Bulk-loads matching CRM leads and incoming ad leads into in-memory lookup maps
 * to avoid N+1 database queries during batch validation.
 */
export async function buildBatchDuplicateContext(params: {
  platform: AdvertisingPlatform;
  phones: string[];
  emails: string[];
  externalLeadIds: string[];
}): Promise<BatchDuplicateContext> {
  const phoneToLead = new Map<string, BatchDuplicateLeadMatch>();
  const emailToLead = new Map<string, BatchDuplicateLeadMatch>();
  const externalIdToIncoming = new Map<string, { id: string; crmLeadId: string | null }>();

  // 1. Bulk lookup by phone variants
  const allPhoneVariants = Array.from(
    new Set(params.phones.flatMap((p) => buildPhoneVariants(p)))
  );
  for (const chunk of chunkArray(allPhoneVariants, 200)) {
    if (chunk.length === 0) continue;
    const rows = await db
      .select({ id: leads.id, name: leads.name, phone: leads.phone })
      .from(leads)
      .where(and(ne(leads.status, "deleted"), inArray(leads.phone, chunk)));

    for (const row of rows) {
      if (!row.phone) continue;
      if (!phoneToLead.has(row.phone)) {
        phoneToLead.set(row.phone, { id: row.id, name: row.name });
      }
    }
  }

  // 2. Bulk lookup by normalized lowercase email
  const uniqueEmails = Array.from(
    new Set(params.emails.map((e) => e.trim().toLowerCase()).filter(Boolean))
  );
  for (const chunk of chunkArray(uniqueEmails, 200)) {
    if (chunk.length === 0) continue;
    const rows = await db
      .select({ id: leads.id, name: leads.name, email: leads.email })
      .from(leads)
      .where(and(ne(leads.status, "deleted"), inArray(sql`lower(${leads.email})`, chunk)));

    for (const row of rows) {
      if (!row.email) continue;
      const key = row.email.trim().toLowerCase();
      if (!emailToLead.has(key)) {
        emailToLead.set(key, { id: row.id, name: row.name });
      }
    }
  }

  // 3. Bulk lookup by platform + externalLeadId
  const uniqueExternalIds = Array.from(
    new Set(params.externalLeadIds.map((id) => id.trim()).filter(Boolean))
  );
  for (const chunk of chunkArray(uniqueExternalIds, 200)) {
    if (chunk.length === 0) continue;
    const rows = await db
      .select({
        id: adIncomingLeads.id,
        externalLeadId: adIncomingLeads.externalLeadId,
        crmLeadId: adIncomingLeads.crmLeadId,
      })
      .from(adIncomingLeads)
      .where(
        and(
          eq(adIncomingLeads.platform, params.platform),
          inArray(adIncomingLeads.externalLeadId, chunk)
        )
      );

    for (const row of rows) {
      if (!row.externalLeadId) continue;
      if (!externalIdToIncoming.has(row.externalLeadId)) {
        externalIdToIncoming.set(row.externalLeadId, {
          id: row.id,
          crmLeadId: row.crmLeadId ?? null,
        });
      }
    }
  }

  return { phoneToLead, emailToLead, externalIdToIncoming };
}

/**
 * Checks a single normalized lead against a pre-fetched BatchDuplicateContext,
 * matching the exact precedence and rules of `checkDuplicate`.
 */
export function checkDuplicateInContext(
  lead: Pick<NormalizedLead, "phone" | "email" | "externalLeadId">,
  context: BatchDuplicateContext
): DuplicateCheckResult & { existingLeadName?: string | null } {
  if (lead.externalLeadId && lead.externalLeadId.trim() !== "") {
    const extMatch = context.externalIdToIncoming.get(lead.externalLeadId.trim());
    if (extMatch) {
      return {
        isDuplicate: true,
        type: "external_id",
        existingLeadId: extMatch.crmLeadId ?? null,
        existingLeadName: null,
        matchedField: "externalLeadId",
      };
    }
  }

  if (lead.phone && lead.phone.trim() !== "") {
    const variants = buildPhoneVariants(lead.phone);
    for (const variant of variants) {
      const match = context.phoneToLead.get(variant);
      if (match) {
        return {
          isDuplicate: true,
          type: "contact_match",
          existingLeadId: match.id,
          existingLeadName: match.name,
          matchedField: "phone",
        };
      }
    }
  }

  if (lead.email && lead.email.trim() !== "") {
    const normalizedEmail = lead.email.trim().toLowerCase();
    const match = context.emailToLead.get(normalizedEmail);
    if (match) {
      return {
        isDuplicate: true,
        type: "contact_match",
        existingLeadId: match.id,
        existingLeadName: match.name,
        matchedField: "email",
      };
    }
  }

  return {
    isDuplicate: false,
    type: "none",
  };
}

/**
 * Lead Deduplication Service
 * Prevents duplicate lead creation across advertising sources and spreadsheet imports.
 */
export async function checkDuplicate(
  lead: NormalizedLead,
  excludeIncomingLeadId?: string | null,
  executor: DbExecutor = db
): Promise<DuplicateCheckResult> {
  // Check 1: Exact Match on Platform & External Lead ID (excluding current pending record)
  if (lead.externalLeadId && lead.externalLeadId.trim() !== "") {
    const conditions = [
      eq(adIncomingLeads.platform, lead.platform),
      eq(adIncomingLeads.externalLeadId, lead.externalLeadId.trim()),
    ];

    if (excludeIncomingLeadId) {
      conditions.push(ne(adIncomingLeads.id, excludeIncomingLeadId));
    }

    const existingSubmission = await executor
      .select({
        id: adIncomingLeads.id,
        crmLeadId: adIncomingLeads.crmLeadId,
        status: adIncomingLeads.status,
      })
      .from(adIncomingLeads)
      .where(and(...conditions))
      .get();

    if (existingSubmission) {
      return {
        isDuplicate: true,
        type: "external_id",
        existingLeadId: existingSubmission.crmLeadId ?? null,
        matchedField: "externalLeadId",
      };
    }
  }

  // Check 2: Match against existing CRM Leads by Phone (excluding soft-deleted CRM leads)
  if (lead.phone && lead.phone.trim() !== "") {
    const variants = buildPhoneVariants(lead.phone);

    if (variants.length > 0) {
      const matchedByPhone = await executor
        .select({ id: leads.id, name: leads.name, phone: leads.phone })
        .from(leads)
        .where(and(ne(leads.status, "deleted"), inArray(leads.phone, variants)))
        .get();

      if (matchedByPhone) {
        return {
          isDuplicate: true,
          type: "contact_match",
          existingLeadId: matchedByPhone.id,
          matchedField: "phone",
        };
      }
    }
  }

  // Check 3: Match against existing CRM Leads by Email
  if (lead.email && lead.email.trim() !== "") {
    const normalizedEmail = lead.email.trim().toLowerCase();

    const matchedByEmail = await executor
      .select({ id: leads.id, name: leads.name, email: leads.email })
      .from(leads)
      .where(
        and(
          ne(leads.status, "deleted"),
          sql`lower(${leads.email}) = ${normalizedEmail}`
        )
      )
      .get();

    if (matchedByEmail) {
      return {
        isDuplicate: true,
        type: "contact_match",
        existingLeadId: matchedByEmail.id,
        matchedField: "email",
      };
    }
  }

  return {
    isDuplicate: false,
    type: "none",
  };
}
