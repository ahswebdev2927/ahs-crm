import { sql, relations } from "drizzle-orm";
import { sqliteTable, text, integer, index, uniqueIndex, check } from "drizzle-orm/sqlite-core";
import { users } from "./users";
import { leads } from "./leads";
import { customers } from "./customers";

/**
 * 1. Ad Platform Connections
 * Stores credentials, OAuth tokens, and connection status for advertising providers.
 */
export const adPlatformConnections = sqliteTable(
  "ad_platform_connections",
  {
    id: text("id").primaryKey(), // UUID
    platform: text("platform", { enum: ["meta", "google"] }).notNull(),
    ownershipType: text("ownership_type", { enum: ["ahs", "client"] })
      .notNull()
      .default("ahs"),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status", { enum: ["connected", "disconnected", "expired", "error"] })
      .notNull()
      .default("connected"),
    accessToken: text("access_token"), // Encrypted at rest; NULL when disconnected
    refreshToken: text("refresh_token"), // Encrypted at rest
    tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
    errorMessage: text("error_message"),
    metadata: text("metadata"), // JSON stringified configuration
    connectedById: text("connected_by_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_platform_connections_platform_idx").on(t.platform),
    index("ad_platform_connections_customer_id_idx").on(t.customerId),
    index("ad_platform_connections_status_idx").on(t.status),
    index("ad_platform_connections_connected_by_idx").on(t.connectedById),
    uniqueIndex("ad_platform_connections_ahs_meta_uidx")
      .on(t.platform)
      .where(sql`${t.platform} = 'meta' AND ${t.ownershipType} = 'ahs' AND ${t.customerId} IS NULL`),
    uniqueIndex("ad_platform_connections_client_meta_uidx")
      .on(t.customerId, t.platform)
      .where(sql`${t.platform} = 'meta' AND ${t.ownershipType} = 'client' AND ${t.customerId} IS NOT NULL`),
    uniqueIndex("ad_platform_connections_ahs_google_uidx")
      .on(t.platform)
      .where(sql`${t.platform} = 'google' AND ${t.ownershipType} = 'ahs' AND ${t.customerId} IS NULL`),
    uniqueIndex("ad_platform_connections_client_google_uidx")
      .on(t.customerId, t.platform)
      .where(sql`${t.platform} = 'google' AND ${t.ownershipType} = 'client' AND ${t.customerId} IS NOT NULL`),
    check(
      "ad_platform_connections_ownership_chk",
      sql`(${t.ownershipType} = 'ahs' AND ${t.customerId} IS NULL) OR (${t.ownershipType} = 'client' AND ${t.customerId} IS NOT NULL)`
    ),
  ]
);

/**
 * 2. Ad Platform Accounts
 * Connected Meta assets (Ad Accounts, Facebook Pages) and Google Ads Customer Accounts.
 */
export const adPlatformAccounts = sqliteTable(
  "ad_platform_accounts",
  {
    id: text("id").primaryKey(), // UUID
    connectionId: text("connection_id")
      .notNull()
      .references(() => adPlatformConnections.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: ["meta", "google"] }).notNull(),
    assetType: text("asset_type", { enum: ["ad_account", "page"] })
      .notNull()
      .default("ad_account"),
    externalAccountId: text("external_account_id").notNull(),
    externalBusinessId: text("external_business_id"),
    businessName: text("business_name"),
    name: text("name").notNull(),
    currency: text("currency").notNull().default("INR"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    status: text("status").notNull().default("active"),
    accessToken: text("access_token"), // Encrypted at rest (e.g. Meta Page Access Token); NULL when disconnected or not applicable
    metadata: text("metadata"), // JSON stringified asset metadata & readiness state
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_platform_accounts_connection_id_idx").on(t.connectionId),
    index("ad_platform_accounts_external_id_idx").on(t.platform, t.externalAccountId),
    index("ad_platform_accounts_status_idx").on(t.status),
    uniqueIndex("ad_platform_accounts_conn_platform_type_ext_uidx").on(
      t.connectionId,
      t.platform,
      t.assetType,
      t.externalAccountId
    ),
  ]
);

/**
 * 3. Ad Campaigns
 * Common campaign metadata across Meta, Google, and internal import campaigns.
 */
export const adCampaigns = sqliteTable(
  "ad_campaigns",
  {
    id: text("id").primaryKey(), // UUID
    accountId: text("account_id").references(() => adPlatformAccounts.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: ["meta", "google", "csv", "excel"] }).notNull(),
    externalCampaignId: text("external_campaign_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    effectiveStatus: text("effective_status"),
    objective: text("objective"),
    dailyBudgetPaise: integer("daily_budget_paise"),
    lifetimeBudgetPaise: integer("lifetime_budget_paise"),
    startTime: integer("start_time", { mode: "timestamp_ms" }),
    stopTime: integer("stop_time", { mode: "timestamp_ms" }),
    metadata: text("metadata"), // JSON stringified provider metadata
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_campaigns_account_id_idx").on(t.accountId),
    index("ad_campaigns_platform_external_idx").on(t.platform, t.externalCampaignId),
    index("ad_campaigns_status_idx").on(t.status),
    uniqueIndex("ad_campaigns_account_platform_ext_uidx")
      .on(t.accountId, t.platform, t.externalCampaignId)
      .where(sql`${t.accountId} IS NOT NULL`),
  ]
);

/**
 * 4. Ad Groups (Meta Ad Sets / Google Ad Groups)
 */
export const adAdGroups = sqliteTable(
  "ad_ad_groups",
  {
    id: text("id").primaryKey(), // UUID
    campaignId: text("campaign_id")
      .notNull()
      .references(() => adCampaigns.id, { onDelete: "cascade" }),
    externalAdGroupId: text("external_ad_group_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    effectiveStatus: text("effective_status"),
    metadata: text("metadata"), // JSON stringified provider metadata
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_ad_groups_campaign_id_idx").on(t.campaignId),
    index("ad_ad_groups_external_id_idx").on(t.externalAdGroupId),
    uniqueIndex("ad_ad_groups_campaign_ext_uidx").on(t.campaignId, t.externalAdGroupId),
  ]
);

/**
 * 5. Ads (Individual Advertisements)
 */
export const adAds = sqliteTable(
  "ad_ads",
  {
    id: text("id").primaryKey(), // UUID
    adGroupId: text("ad_group_id")
      .notNull()
      .references(() => adAdGroups.id, { onDelete: "cascade" }),
    leadFormId: text("lead_form_id").references(() => adLeadForms.id, { onDelete: "set null" }),
    externalAdId: text("external_ad_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    effectiveStatus: text("effective_status"),
    metadata: text("metadata"), // JSON stringified provider metadata (e.g. creativeId, externalFormId)
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_ads_ad_group_id_idx").on(t.adGroupId),
    index("ad_ads_lead_form_id_idx").on(t.leadFormId),
    index("ad_ads_external_id_idx").on(t.externalAdId),
    uniqueIndex("ad_ads_ad_group_ext_uidx").on(t.adGroupId, t.externalAdId),
  ]
);

/**
 * 6. Ad Lead Forms
 */
export const adLeadForms = sqliteTable(
  "ad_lead_forms",
  {
    id: text("id").primaryKey(), // UUID
    accountId: text("account_id").references(() => adPlatformAccounts.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: ["meta", "google"] }).notNull(),
    externalFormId: text("external_form_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    locale: text("locale"),
    fieldMapping: text("field_mapping"), // JSON mapping provider fields to CRM lead properties
    metadata: text("metadata"), // JSON stringified form questions, leadsCount, createdTime
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_lead_forms_account_id_idx").on(t.accountId),
    index("ad_lead_forms_external_id_idx").on(t.platform, t.externalFormId),
    uniqueIndex("ad_lead_forms_account_platform_ext_uidx")
      .on(t.accountId, t.platform, t.externalFormId)
      .where(sql`${t.accountId} IS NOT NULL`),
  ]
);

/**
 * 7. Incoming Leads
 * Raw and normalized ingestion log from all advertising and spreadsheet sources.
 */
export const adIncomingLeads = sqliteTable(
  "ad_incoming_leads",
  {
    id: text("id").primaryKey(), // UUID
    platform: text("platform", { enum: ["meta", "google", "csv", "excel"] }).notNull(),
    connectionId: text("connection_id").references(() => adPlatformConnections.id, { onDelete: "set null" }),
    accountId: text("account_id").references(() => adPlatformAccounts.id, { onDelete: "set null" }),
    campaignId: text("campaign_id").references(() => adCampaigns.id, { onDelete: "set null" }),
    formId: text("form_id").references(() => adLeadForms.id, { onDelete: "set null" }),
    externalLeadId: text("external_lead_id"),
    rawPayload: text("raw_payload").notNull(), // JSON
    normalizedPayload: text("normalized_payload"), // JSON
    status: text("status", { enum: ["pending", "processed", "duplicate_detected", "failed", "quarantined"] })
      .notNull()
      .default("pending"),
    duplicateOfLeadId: text("duplicate_of_lead_id").references(() => leads.id, { onDelete: "set null" }),
    crmLeadId: text("crm_lead_id").references(() => leads.id, { onDelete: "set null" }),
    errorMessage: text("error_message"),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_incoming_leads_platform_status_idx").on(t.platform, t.status),
    index("ad_incoming_leads_external_lead_idx").on(t.platform, t.externalLeadId),
    uniqueIndex("ad_incoming_leads_platform_ext_lead_uidx")
      .on(t.platform, t.externalLeadId)
      .where(sql`${t.externalLeadId} IS NOT NULL`),
    index("ad_incoming_leads_crm_lead_idx").on(t.crmLeadId),
    index("ad_incoming_leads_created_at_idx").on(t.createdAt),
  ]
);

/**
 * 8. Webhook Events
 * Audit trail of raw incoming webhook notifications from Meta / Google.
 */
export const adWebhookEvents = sqliteTable(
  "ad_webhook_events",
  {
    id: text("id").primaryKey(), // UUID
    platform: text("platform", { enum: ["meta", "google"] }).notNull(),
    connectionId: text("connection_id").references(() => adPlatformConnections.id, {
      onDelete: "set null",
    }),
    accountId: text("account_id").references(() => adPlatformAccounts.id, {
      onDelete: "set null",
    }),
    eventId: text("event_id"),
    externalLeadId: text("external_lead_id"),
    payload: text("payload").notNull(), // Raw JSON
    status: text("status", {
      enum: ["received", "queued", "ignored", "processed", "failed"],
    })
      .notNull()
      .default("received"),
    errorMessage: text("error_message"),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    uniqueIndex("ad_webhook_events_platform_event_uidx")
      .on(t.platform, t.eventId)
      .where(sql`${t.eventId} IS NOT NULL`),
    index("ad_webhook_events_account_created_idx").on(t.accountId, t.createdAt),
    index("ad_webhook_events_status_created_idx").on(t.status, t.createdAt),
  ]
);

/**
 * 9. Sync Jobs
 * Persistent background ingestion and sync jobs.
 */
export const adSyncJobs = sqliteTable(
  "ad_sync_jobs",
  {
    id: text("id").primaryKey(), // UUID
    platform: text("platform", { enum: ["meta", "google", "csv", "excel"] }).notNull(),
    jobType: text("job_type").notNull(),
    webhookEventId: text("webhook_event_id").references(() => adWebhookEvents.id, {
      onDelete: "set null",
    }),
    idempotencyKey: text("idempotency_key"),
    status: text("status", { enum: ["pending", "running", "completed", "failed", "retrying"] })
      .notNull()
      .default("pending"),
    lockOwnerId: text("lock_owner_id"),
    heartbeatAt: integer("heartbeat_at", { mode: "timestamp_ms" }),
    leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp_ms" }),
    retryCount: integer("retry_count").notNull().default(0),
    errorMessage: text("error_message"),
    metadata: text("metadata"), // JSON
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_sync_jobs_platform_status_idx").on(t.platform, t.status),
    index("ad_sync_jobs_created_at_idx").on(t.createdAt),
    uniqueIndex("ad_sync_jobs_running_lock_uidx")
      .on(t.platform, t.jobType)
      .where(sql`${t.status} = 'running'`),
    uniqueIndex("ad_sync_jobs_idempotency_key_uidx")
      .on(t.platform, t.jobType, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ]
);

/**
 * 10. Sync Logs
 * Diagnostics log for ad synchronization runs.
 */
export const adSyncLogs = sqliteTable(
  "ad_sync_logs",
  {
    id: text("id").primaryKey(), // UUID
    syncJobId: text("sync_job_id")
      .notNull()
      .references(() => adSyncJobs.id, { onDelete: "cascade" }),
    level: text("level").notNull().default("info"),
    message: text("message").notNull(),
    context: text("context"), // JSON
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_sync_logs_sync_job_id_idx").on(t.syncJobId),
    index("ad_sync_logs_created_at_idx").on(t.createdAt),
  ]
);

/**
 * 11. Campaign Assignments
 * Deterministic lead distribution configuration per campaign.
 */
export const adCampaignAssignments = sqliteTable(
  "ad_campaign_assignments",
  {
    id: text("id").primaryKey(), // UUID
    campaignId: text("campaign_id").references(() => adCampaigns.id, { onDelete: "cascade" }),
    adId: text("ad_id").references(() => adAds.id, { onDelete: "cascade" }),
    method: text("method", { enum: ["single", "percentage", "manual", "unassigned"] })
      .notNull()
      .default("percentage"),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    allocatedPercentage: integer("allocated_percentage").notNull().default(0),
    assignedCount: integer("assigned_count").notNull().default(0),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_campaign_assignments_campaign_id_idx").on(t.campaignId),
    index("ad_campaign_assignments_ad_id_idx").on(t.adId),
    index("ad_campaign_assignments_user_id_idx").on(t.userId),
    index("ad_campaign_assignments_active_idx").on(t.isActive),
    check(
      "ad_campaign_assignments_scope_chk",
      sql`NOT (${t.campaignId} IS NOT NULL AND ${t.adId} IS NOT NULL)`
    ),
  ]
);

/**
 * 12. Import Batches
 * Sessions for CSV/Excel lead spreadsheet uploads.
 */
export const adImportBatches = sqliteTable(
  "ad_import_batches",
  {
    id: text("id").primaryKey(), // UUID
    fileName: text("file_name").notNull(),
    fileSize: integer("file_size").notNull(),
    selectedSheet: text("selected_sheet"),
    headerRowNumber: integer("header_row_number"),
    columnMapping: text("column_mapping"), // JSON: ColumnMappingConfig
    importRules: text("import_rules"), // JSON: ImportRulesConfig
    validationSummary: text("validation_summary"), // JSON: ValidationSummary
    validatedAt: integer("validated_at", { mode: "timestamp_ms" }),
    totalRows: integer("total_rows").notNull().default(0),
    importedCount: integer("imported_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    status: text("status", {
      enum: ["draft", "staging", "staged", "processing", "completed", "cancelled", "failed"],
    })
      .notNull()
      .default("draft"),
    progressMetadata: text("progress_metadata"), // JSON: { stage, currentChunk, totalChunks, stagedRows, errorMessage?, ... }
    createdById: text("created_by_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_import_batches_created_by_idx").on(t.createdById),
    index("ad_import_batches_status_idx").on(t.status),
    index("ad_import_batches_created_at_idx").on(t.createdAt),
  ]
);

/**
 * 13. Import Rows
 * Detailed row-by-row audit for spreadsheet imports.
 */
export const adImportRows = sqliteTable(
  "ad_import_rows",
  {
    id: text("id").primaryKey(), // UUID
    batchId: text("batch_id")
      .notNull()
      .references(() => adImportBatches.id, { onDelete: "cascade" }),
    sheetName: text("sheet_name").notNull().default("default"),
    rowNumber: integer("row_number").notNull(),
    rawData: text("raw_data").notNull(), // Complete JSON record
    status: text("status", { enum: ["staged", "pending", "imported", "duplicate", "failed"] })
      .notNull()
      .default("staged"),
    validationStatus: text("validation_status", { enum: ["valid", "warning", "duplicate", "invalid"] }),
    disposition: text("disposition", { enum: ["import", "skip", "flag", "reject"] }),
    validationErrors: text("validation_errors"), // JSON: RowValidationIssue[]
    validatedAt: integer("validated_at", { mode: "timestamp_ms" }),
    errorMessage: text("error_message"),
    crmLeadId: text("crm_lead_id").references(() => leads.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("ad_import_rows_batch_id_idx").on(t.batchId),
    index("ad_import_rows_batch_val_status_idx").on(t.batchId, t.validationStatus),
    index("ad_import_rows_batch_disposition_idx").on(t.batchId, t.disposition),
    index("ad_import_rows_crm_lead_id_idx").on(t.crmLeadId),
    uniqueIndex("ad_import_rows_batch_sheet_row_uidx").on(t.batchId, t.sheetName, t.rowNumber),
  ]
);

// Relational Definitions
export const adPlatformConnectionsRelations = relations(adPlatformConnections, ({ one, many }) => ({
  connectedBy: one(users, {
    fields: [adPlatformConnections.connectedById],
    references: [users.id],
  }),
  customer: one(customers, {
    fields: [adPlatformConnections.customerId],
    references: [customers.id],
  }),
  accounts: many(adPlatformAccounts),
}));

export const adPlatformAccountsRelations = relations(adPlatformAccounts, ({ one, many }) => ({
  connection: one(adPlatformConnections, {
    fields: [adPlatformAccounts.connectionId],
    references: [adPlatformConnections.id],
  }),
  campaigns: many(adCampaigns),
  leadForms: many(adLeadForms),
}));

export const adCampaignsRelations = relations(adCampaigns, ({ one, many }) => ({
  account: one(adPlatformAccounts, {
    fields: [adCampaigns.accountId],
    references: [adPlatformAccounts.id],
  }),
  adGroups: many(adAdGroups),
  assignments: many(adCampaignAssignments),
}));

export const adAdGroupsRelations = relations(adAdGroups, ({ one, many }) => ({
  campaign: one(adCampaigns, {
    fields: [adAdGroups.campaignId],
    references: [adCampaigns.id],
  }),
  ads: many(adAds),
}));

export const adAdsRelations = relations(adAds, ({ one, many }) => ({
  adGroup: one(adAdGroups, {
    fields: [adAds.adGroupId],
    references: [adAdGroups.id],
  }),
  leadForm: one(adLeadForms, {
    fields: [adAds.leadFormId],
    references: [adLeadForms.id],
  }),
  assignments: many(adCampaignAssignments),
}));

export const adCampaignAssignmentsRelations = relations(adCampaignAssignments, ({ one }) => ({
  campaign: one(adCampaigns, {
    fields: [adCampaignAssignments.campaignId],
    references: [adCampaigns.id],
  }),
  ad: one(adAds, {
    fields: [adCampaignAssignments.adId],
    references: [adAds.id],
  }),
  user: one(users, {
    fields: [adCampaignAssignments.userId],
    references: [users.id],
  }),
}));

export const adIncomingLeadsRelations = relations(adIncomingLeads, ({ one }) => ({
  campaign: one(adCampaigns, {
    fields: [adIncomingLeads.campaignId],
    references: [adCampaigns.id],
  }),
  crmLead: one(leads, {
    fields: [adIncomingLeads.crmLeadId],
    references: [leads.id],
  }),
  duplicateOfLead: one(leads, {
    fields: [adIncomingLeads.duplicateOfLeadId],
    references: [leads.id],
  }),
}));

export const adWebhookEventsRelations = relations(adWebhookEvents, ({ one, many }) => ({
  connection: one(adPlatformConnections, {
    fields: [adWebhookEvents.connectionId],
    references: [adPlatformConnections.id],
  }),
  account: one(adPlatformAccounts, {
    fields: [adWebhookEvents.accountId],
    references: [adPlatformAccounts.id],
  }),
  syncJobs: many(adSyncJobs),
}));

export const adSyncJobsRelations = relations(adSyncJobs, ({ one, many }) => ({
  webhookEvent: one(adWebhookEvents, {
    fields: [adSyncJobs.webhookEventId],
    references: [adWebhookEvents.id],
  }),
  logs: many(adSyncLogs),
}));

export const adImportBatchesRelations = relations(adImportBatches, ({ one, many }) => ({
  createdBy: one(users, {
    fields: [adImportBatches.createdById],
    references: [users.id],
  }),
  rows: many(adImportRows),
}));

export const adImportRowsRelations = relations(adImportRows, ({ one }) => ({
  batch: one(adImportBatches, {
    fields: [adImportRows.batchId],
    references: [adImportBatches.id],
  }),
  crmLead: one(leads, {
    fields: [adImportRows.crmLeadId],
    references: [leads.id],
  }),
}));
