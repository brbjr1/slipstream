ALTER TABLE `source_streams` ADD `gone_since` integer;--> statement-breakpoint
ALTER TABLE `sources` ADD `auto_add_all` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `sources` ADD `remove_gone_days` integer;