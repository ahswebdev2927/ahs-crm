DROP INDEX `ad_webhook_events_platform_event_idx`;--> statement-breakpoint
ALTER TABLE `ad_webhook_events` ADD `connection_id` text REFERENCES ad_platform_connections(id);--> statement-breakpoint
ALTER TABLE `ad_webhook_events` ADD `account_id` text REFERENCES ad_platform_accounts(id);--> statement-breakpoint
ALTER TABLE `ad_webhook_events` ADD `external_lead_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_webhook_events_platform_event_uidx` ON `ad_webhook_events` (`platform`,`event_id`) WHERE "ad_webhook_events"."event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ad_webhook_events_account_created_idx` ON `ad_webhook_events` (`account_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `ad_sync_jobs` ADD `webhook_event_id` text REFERENCES ad_webhook_events(id);--> statement-breakpoint
ALTER TABLE `ad_sync_jobs` ADD `idempotency_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_sync_jobs_idempotency_key_uidx` ON `ad_sync_jobs` (`platform`,`job_type`,`idempotency_key`) WHERE "ad_sync_jobs"."idempotency_key" IS NOT NULL;