CREATE TABLE `player_logins` (
	`user_id` text PRIMARY KEY,
	`username` text NOT NULL,
	`sealed_password` text NOT NULL,
	`device_id` text NOT NULL,
	`session_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_player_logins_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_player_logins_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_player_logins_session_id_sessions_id_fk` FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `player_logins_username_unique` ON `player_logins` (`username`);