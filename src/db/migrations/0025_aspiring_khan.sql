PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ad_campaign_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text,
	`ad_id` text,
	`method` text DEFAULT 'percentage' NOT NULL,
	`user_id` text,
	`allocated_percentage` integer DEFAULT 0 NOT NULL,
	`assigned_count` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `ad_campaigns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ad_id`) REFERENCES `ad_ads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ad_campaign_assignments_scope_chk" CHECK(NOT ("__new_ad_campaign_assignments"."campaign_id" IS NOT NULL AND "__new_ad_campaign_assignments"."ad_id" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_ad_campaign_assignments`("id", "campaign_id", "ad_id", "method", "user_id", "allocated_percentage", "assigned_count", "is_active", "created_at", "updated_at") SELECT "id", "campaign_id", NULL, "method", "user_id", "allocated_percentage", "assigned_count", "is_active", "created_at", "updated_at" FROM `ad_campaign_assignments`;--> statement-breakpoint
DROP TABLE `ad_campaign_assignments`;--> statement-breakpoint
ALTER TABLE `__new_ad_campaign_assignments` RENAME TO `ad_campaign_assignments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_campaign_id_idx` ON `ad_campaign_assignments` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_ad_id_idx` ON `ad_campaign_assignments` (`ad_id`);--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_user_id_idx` ON `ad_campaign_assignments` (`user_id`);--> statement-breakpoint
CREATE INDEX `ad_campaign_assignments_active_idx` ON `ad_campaign_assignments` (`is_active`);--> statement-breakpoint
ALTER TABLE `ad_ad_groups` ADD `effective_status` text;--> statement-breakpoint
ALTER TABLE `ad_ad_groups` ADD `metadata` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_ad_groups_campaign_ext_uidx` ON `ad_ad_groups` (`campaign_id`,`external_ad_group_id`);--> statement-breakpoint
ALTER TABLE `ad_ads` ADD `lead_form_id` text REFERENCES ad_lead_forms(id);--> statement-breakpoint
ALTER TABLE `ad_ads` ADD `effective_status` text;--> statement-breakpoint
ALTER TABLE `ad_ads` ADD `metadata` text;--> statement-breakpoint
CREATE INDEX `ad_ads_lead_form_id_idx` ON `ad_ads` (`lead_form_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ad_ads_ad_group_ext_uidx` ON `ad_ads` (`ad_group_id`,`external_ad_id`);--> statement-breakpoint
ALTER TABLE `ad_campaigns` ADD `effective_status` text;--> statement-breakpoint
ALTER TABLE `ad_campaigns` ADD `metadata` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_campaigns_account_platform_ext_uidx` ON `ad_campaigns` (`account_id`,`platform`,`external_campaign_id`) WHERE "ad_campaigns"."account_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `ad_lead_forms` ADD `locale` text;--> statement-breakpoint
ALTER TABLE `ad_lead_forms` ADD `metadata` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_lead_forms_account_platform_ext_uidx` ON `ad_lead_forms` (`account_id`,`platform`,`external_form_id`) WHERE "ad_lead_forms"."account_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `ad_sync_jobs` ADD `lock_owner_id` text;--> statement-breakpoint
ALTER TABLE `ad_sync_jobs` ADD `heartbeat_at` integer;--> statement-breakpoint
ALTER TABLE `ad_sync_jobs` ADD `lease_expires_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_sync_jobs_running_lock_uidx` ON `ad_sync_jobs` (`platform`,`job_type`) WHERE "ad_sync_jobs"."status" = 'running';