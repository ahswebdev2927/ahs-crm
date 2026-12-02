CREATE TABLE `oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`nonce_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`customer_id` text,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_states_nonce_hash_uidx` ON `oauth_states` (`nonce_hash`);--> statement-breakpoint
CREATE INDEX `oauth_states_expires_at_idx` ON `oauth_states` (`expires_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ad_platform_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`ownership_type` text DEFAULT 'ahs' NOT NULL,
	`customer_id` text,
	`name` text NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`token_expires_at` integer,
	`error_message` text,
	`metadata` text,
	`connected_by_id` text NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connected_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ad_platform_connections_ownership_chk" CHECK(("ownership_type" = 'ahs' AND "customer_id" IS NULL) OR ("ownership_type" = 'client' AND "customer_id" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_ad_platform_connections`("id", "platform", "ownership_type", "customer_id", "name", "status", "access_token", "refresh_token", "token_expires_at", "error_message", "metadata", "connected_by_id", "created_at", "updated_at") SELECT "id", "platform", 'ahs', NULL, "name", "status", "access_token", "refresh_token", "token_expires_at", "error_message", "metadata", "connected_by_id", "created_at", "updated_at" FROM `ad_platform_connections`;--> statement-breakpoint
DROP TABLE `ad_platform_connections`;--> statement-breakpoint
ALTER TABLE `__new_ad_platform_connections` RENAME TO `ad_platform_connections`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ad_platform_connections_platform_idx` ON `ad_platform_connections` (`platform`);--> statement-breakpoint
CREATE INDEX `ad_platform_connections_customer_id_idx` ON `ad_platform_connections` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ad_platform_connections_status_idx` ON `ad_platform_connections` (`status`);--> statement-breakpoint
CREATE INDEX `ad_platform_connections_connected_by_idx` ON `ad_platform_connections` (`connected_by_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ad_platform_connections_ahs_meta_uidx` ON `ad_platform_connections` (`platform`) WHERE "ad_platform_connections"."platform" = 'meta' AND "ad_platform_connections"."ownership_type" = 'ahs' AND "ad_platform_connections"."customer_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ad_platform_connections_client_meta_uidx` ON `ad_platform_connections` (`customer_id`,`platform`) WHERE "ad_platform_connections"."platform" = 'meta' AND "ad_platform_connections"."ownership_type" = 'client' AND "ad_platform_connections"."customer_id" IS NOT NULL;