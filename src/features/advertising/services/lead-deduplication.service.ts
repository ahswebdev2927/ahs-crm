import { db } from "@/db";
import { eq, and, or, sql, ne } from "drizzle-orm";
import { leads, adIncomingLeads } from "@/db/schema";
import type { NormalizedLead, DuplicateCheckResult } from "../types";

/**
 * Lead Deduplication Service
 * Prevents duplicate lead creation across advertising sources and spreadsheet imports.
 */
export async function checkDuplicate(
  lead: NormalizedLead,
  excludeIncomingLeadId?: string | null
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

    const existingSubmission = await db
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

  // Check 2: Match against existing CRM Leads by Phone
  if (lead.phone && lead.phone.trim() !== "") {
    const normalizedPhone = lead.phone.trim();

    // Check exact phone or phone ending with 10 digits
    const matchedByPhone = await db
      .select({ id: leads.id, name: leads.name, phone: leads.phone })
      .from(leads)
      .where(
        or(
          eq(leads.phone, normalizedPhone),
          eq(leads.phone, `+91${normalizedPhone}`),
          eq(leads.phone, `91${normalizedPhone}`),
          eq(leads.phone, `0${normalizedPhone}`)
        )
      )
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

  // Check 3: Match against existing CRM Leads by Email
  if (lead.email && lead.email.trim() !== "") {
    const normalizedEmail = lead.email.trim().toLowerCase();

    const matchedByEmail = await db
      .select({ id: leads.id, name: leads.name, email: leads.email })
      .from(leads)
      .where(sql`lower(${leads.email}) = ${normalizedEmail}`)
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
