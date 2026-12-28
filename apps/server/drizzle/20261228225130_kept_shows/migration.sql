CREATE TABLE `kept_shows` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`title` text,
	`subtitle` text,
	`from_ms` integer NOT NULL,
	`to_ms` integer NOT NULL,
	`spot_ms` integer NOT NULL,
	`paused_at` integer NOT NULL,
	`keep_until` integer NOT NULL,
	CONSTRAINT `fk_kept_shows_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_kept_shows_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kept_shows_user_channel_unique` ON `kept_shows` (`user_id`,`channel_id`);