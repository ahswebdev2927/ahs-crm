ALTER TABLE `ad_import_batches` ADD `validation_summary` text;--> statement-breakpoint
ALTER TABLE `ad_import_batches` ADD `validated_at` integer;--> statement-breakpoint
ALTER TABLE `ad_import_rows` ADD `validation_status` text;--> statement-breakpoint
ALTER TABLE `ad_import_rows` ADD `validation_errors` text;--> statement-breakpoint
ALTER TABLE `ad_import_rows` ADD `validated_at` integer;--> statement-breakpoint
CREATE INDEX `ad_import_rows_batch_val_status_idx` ON `ad_import_rows` (`batch_id`,`validation_status`);