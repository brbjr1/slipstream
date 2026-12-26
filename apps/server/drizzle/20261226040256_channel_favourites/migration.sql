CREATE TABLE `channel_favourites` (
	`user_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`favourite` integer NOT NULL,
	CONSTRAINT `channel_favourites_pk` PRIMARY KEY(`user_id`, `channel_id`),
	CONSTRAINT `fk_channel_favourites_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_channel_favourites_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE CASCADE
);
