CREATE TABLE `ad_ad_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`external_ad_group_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `ad_campaigns`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_ad_groups_campaign_id_idx` ON `ad_ad_groups` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `ad_ad_groups_external_id_idx` ON `ad_ad_groups` (`external_ad_group_id`);--> statement-breakpoint
CREATE TABLE `ad_ads` (
	`id` text PRIMARY KEY NOT NULL,
	`ad_group_id` text NOT NULL,
	`external_ad_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`ad_group_id`) REFERENCES `ad_ad_groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_ads_ad_group_id_idx` ON `ad_ads` (`ad_group_id`);--> statement-breakpoint
CREATE INDEX `ad_ads_external_id_idx` ON `ad_ads` (`external_ad_id`);--> statement-breakpoint
CREATE TABLE `ad_campaign_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text,
	`method` text DEFAULT 'percentage' NOT NULL,
	`user_id` text NOT NULL,
	`allocated_percentage` integer DEFAULT 0 NOT NULL,
	`assigned_count` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `ad_campaigns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_campaign_id_idx` ON `ad_campaign_assignments` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_user_id_idx` ON `ad_campaign_assignments` (`user_id`);--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_active_idx` ON `ad_campaign_assignments` (`is_active`);--> statement-breakpoint
CREATE TABLE `ad_campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`platform` text NOT NULL,
	`external_campaign_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`objective` text,
	`daily_budget_paise` integer,
	`lifetime_budget_paise` integer,
	`start_time` integer,
	`stop_time` integer,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `ad_platform_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_campaigns_account_id_idx` ON `ad_campaigns` (`account_id`);--> statement-breakpoint
CREATE INDEX `ad_campaigns_platform_external_idx` ON `ad_campaigns` (`platform`,`external_campaign_id`);--> statement-breakpoint
CREATE INDEX `ad_campaigns_status_idx` ON `ad_campaigns` (`status`);--> statement-breakpoint
CREATE TABLE `ad_import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`file_name` text NOT NULL,
	`file_size` integer NOT NULL,
	`total_rows` integer DEFAULT 0 NOT NULL,
	`imported_count` integer DEFAULT 0 NOT NULL,
	`duplicate_count` integer DEFAULT 0 NOT NULL,
	`failed_count` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'completed' NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ad_import_batches_created_by_idx` ON `ad_import_batches` (`created_by_id`);--> statement-breakpoint
CREATE INDEX `ad_import_batches_created_at_idx` ON `ad_import_batches` (`created_at`);--> statement-breakpoint
CREATE TABLE `ad_import_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`row_number` integer NOT NULL,
	`raw_data` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`error_message` text,
	`crm_lead_id` text,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `ad_import_batches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`crm_lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ad_import_rows_batch_id_idx` ON `ad_import_rows` (`batch_id`);--> statement-breakpoint
CREATE INDEX `ad_import_rows_crm_lead_id_idx` ON `ad_import_rows` (`crm_lead_id`);--> statement-breakpoint
CREATE TABLE `ad_incoming_leads` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`connection_id` text,
	`account_id` text,
	`campaign_id` text,
	`form_id` text,
	`external_lead_id` text,
	`raw_payload` text NOT NULL,
	`normalized_payload` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`duplicate_of_lead_id` text,
	`crm_lead_id` text,
	`error_message` text,
	`processed_at` integer,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ad_platform_connections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`account_id`) REFERENCES `ad_platform_accounts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`campaign_id`) REFERENCES `ad_campaigns`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`form_id`) REFERENCES `ad_lead_forms`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`duplicate_of_lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`crm_lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ad_incoming_leads_platform_status_idx` ON `ad_incoming_leads` (`platform`,`status`);--> statement-breakpoint
CREATE INDEX `ad_incoming_leads_external_lead_idx` ON `ad_incoming_leads` (`platform`,`external_lead_id`);--> statement-breakpoint
CREATE INDEX `ad_incoming_leads_crm_lead_idx` ON `ad_incoming_leads` (`crm_lead_id`);--> statement-breakpoint
CREATE INDEX `ad_incoming_leads_created_at_idx` ON `ad_incoming_leads` (`created_at`);--> statement-breakpoint
CREATE TABLE `ad_lead_forms` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`platform` text NOT NULL,
	`external_form_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`field_mapping` text,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `ad_platform_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_lead_forms_account_id_idx` ON `ad_lead_forms` (`account_id`);--> statement-breakpoint
CREATE INDEX `ad_lead_forms_external_id_idx` ON `ad_lead_forms` (`platform`,`external_form_id`);--> statement-breakpoint
CREATE TABLE `ad_platform_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`platform` text NOT NULL,
	`external_account_id` text NOT NULL,
	`name` text NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`timezone` text DEFAULT 'Asia/Kolkata' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ad_platform_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_platform_accounts_connection_id_idx` ON `ad_platform_accounts` (`connection_id`);--> statement-breakpoint
CREATE INDEX `ad_platform_accounts_external_id_idx` ON `ad_platform_accounts` (`platform`,`external_account_id`);--> statement-breakpoint
CREATE INDEX `ad_platform_accounts_status_idx` ON `ad_platform_accounts` (`status`);--> statement-breakpoint
CREATE TABLE `ad_platform_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`access_token` text NOT NULL,
	`refresh_token` text,
	`token_expires_at` integer,
	`error_message` text,
	`metadata` text,
	`connected_by_id` text NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`connected_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ad_platform_connections_platform_idx` ON `ad_platform_connections` (`platform`);--> statement-breakpoint
CREATE INDEX `ad_platform_connections_status_idx` ON `ad_platform_connections` (`status`);--> statement-breakpoint
CREATE INDEX `ad_platform_connections_connected_by_idx` ON `ad_platform_connections` (`connected_by_id`);--> statement-breakpoint
CREATE TABLE `ad_sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`job_type` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`metadata` text,
	`started_at` integer,
	`completed_at` integer,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ad_sync_jobs_platform_status_idx` ON `ad_sync_jobs` (`platform`,`status`);--> statement-breakpoint
CREATE INDEX `ad_sync_jobs_created_at_idx` ON `ad_sync_jobs` (`created_at`);--> statement-breakpoint
CREATE TABLE `ad_sync_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`sync_job_id` text NOT NULL,
	`level` text DEFAULT 'info' NOT NULL,
	`message` text NOT NULL,
	`context` text,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`sync_job_id`) REFERENCES `ad_sync_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ad_sync_logs_sync_job_id_idx` ON `ad_sync_logs` (`sync_job_id`);--> statement-breakpoint
CREATE INDEX `ad_sync_logs_created_at_idx` ON `ad_sync_logs` (`created_at`);--> statement-breakpoint
CREATE TABLE `ad_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`event_id` text,
	`payload` text NOT NULL,
	`status` text DEFAULT 'received' NOT NULL,
	`error_message` text,
	`processed_at` integer,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ad_webhook_events_platform_event_idx` ON `ad_webhook_events` (`platform`,`event_id`);--> statement-breakpoint
CREATE INDEX `ad_webhook_events_status_created_idx` ON `ad_webhook_events` (`status`,`created_at`);