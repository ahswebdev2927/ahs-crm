ALTER TABLE `ad_import_batches` ADD `progress_metadata` text;--> statement-breakpoint
ALTER TABLE `ad_import_rows` ADD `sheet_name` text DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ad_import_batches_status_idx` ON `ad_import_batches` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ad_import_rows_batch_sheet_row_uidx` ON `ad_import_rows` (`batch_id`,`sheet_name`,`row_number`);
