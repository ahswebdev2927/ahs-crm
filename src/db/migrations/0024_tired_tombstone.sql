ALTER TABLE `ad_platform_accounts` ADD `asset_type` text DEFAULT 'ad_account' NOT NULL;--> statement-breakpoint
ALTER TABLE `ad_platform_accounts` ADD `external_business_id` text;--> statement-breakpoint
ALTER TABLE `ad_platform_accounts` ADD `business_name` text;--> statement-breakpoint
ALTER TABLE `ad_platform_accounts` ADD `access_token` text;--> statement-breakpoint
ALTER TABLE `ad_platform_accounts` ADD `metadata` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_platform_accounts_conn_platform_type_ext_uidx` ON `ad_platform_accounts` (`connection_id`,`platform`,`asset_type`,`external_account_id`);