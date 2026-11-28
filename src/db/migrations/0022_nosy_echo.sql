ALTER TABLE `ad_import_batches` ADD `import_rules` text;--> statement-breakpoint
ALTER TABLE `ad_import_rows` ADD `disposition` text;--> statement-breakpoint
CREATE INDEX `ad_import_rows_batch_disposition_idx` ON `ad_import_rows` (`batch_id`,`disposition`);