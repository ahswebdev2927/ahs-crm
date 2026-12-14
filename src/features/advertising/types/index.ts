import type { DbExecutor } from "@/db";

/**
 * Core Domain Types for AHS CRM V2 - Advertising & Lead Acquisition
 */

export type AdvertisingPlatform = "meta" | "google" | "csv" | "excel";

export type ConnectionStatus = "connected" | "disconnected" | "expired" | "error";

export type IncomingLeadStatus =
  | "pending"
  | "processed"
  | "duplicate_detected"
  | "failed"
  | "quarantined";

export type SyncJobStatus = "pending" | "running" | "completed" | "failed" | "retrying";

export type AssignmentMethod = "single" | "percentage" | "manual" | "unassigned";

export interface NormalizedLead {
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  requirements: string | null;
  notes: string | null;
  platform: AdvertisingPlatform;
  externalLeadId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adGroupId: string | null;
  adGroupName: string | null;
  adId: string | null;
  adName: string | null;
  formId: string | null;
  formName: string | null;
  pageId?: string | null;
  submittedAt?: string | null;
  customFields?: Record<string, unknown>;
}

export type DuplicateMatchType = "external_id" | "contact_match" | "none";

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  type: DuplicateMatchType;
  existingLeadId?: string | null;
  matchedField?: "phone" | "email" | "externalLeadId" | null;
}

export interface IntakeResult {
  status: IncomingLeadStatus;
  incomingLeadId: string;
  crmLeadId?: string | null;
  assignedOwnerId?: string | null;
  isDuplicate: boolean;
  duplicateOfLeadId?: string | null;
  error?: string | null;
  postCommitEffects?: () => Promise<void>;
}

export interface IntakeOptions {
  platform: AdvertisingPlatform;
  connectionId?: string | null;
  accountId?: string | null;
  campaignId?: string | null;
  adId?: string | null;
  externalLeadId?: string | null;
  sourceLabel?: string | null;
  creatorId?: string | null;
  rawPayload: Record<string, unknown>;
  tx?: DbExecutor;
  deferSideEffects?: boolean;
  importRowId?: string;
}

export interface CampaignAssignmentRuleItem {
  id: string;
  campaignId: string | null;
  adId?: string | null;
  method: AssignmentMethod;
  userId: string | null;
  allocatedPercentage: number;
  assignedCount: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  user?: {
    id: string;
    name: string;
    email: string;
  } | null;
}

export interface PlatformConnectionItem {
  id: string;
  platform: AdvertisingPlatform;
  name: string;
  status: ConnectionStatus;
  tokenExpiresAt: Date | null;
  errorMessage: string | null;
  metadata: Record<string, unknown> | null;
  connectedById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdvertisingCampaignItem {
  id: string;
  platform: AdvertisingPlatform;
  accountId: string | null;
  externalCampaignId: string;
  name: string;
  status: string;
  objective: string | null;
  dailyBudgetPaise: number | null;
  lifetimeBudgetPaise: number | null;
  startTime: Date | null;
  stopTime: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IncomingLeadItem {
  id: string;
  platform: AdvertisingPlatform;
  connectionId: string | null;
  accountId: string | null;
  campaignId: string | null;
  externalLeadId: string | null;
  rawPayload: string;
  normalizedPayload: string | null;
  status: IncomingLeadStatus;
  duplicateOfLeadId: string | null;
  crmLeadId: string | null;
  errorMessage: string | null;
  processedAt: Date | null;
  createdAt: Date;
}

export type SelectedAssignmentTarget =
  | { type: "global" }
  | { type: "campaign"; id: string; name: string; accountName: string }
  | {
      type: "ad";
      id: string;
      name: string;
      campaignId: string;
      campaignName: string;
      adSetName: string;
    };
