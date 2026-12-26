CREATE TABLE `recording_breaks` (
	`recording_id` text PRIMARY KEY,
	`breaks` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_recording_breaks_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE CASCADE
);
