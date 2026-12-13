CREATE TABLE `notification_feedback_target` (
	`notification_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`url` text NOT NULL,
	`token_ciphertext` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_feedback_target_user_idx` ON `notification_feedback_target` (`user_id`);--> statement-breakpoint
CREATE TABLE `notification_signal` (
	`id` text PRIMARY KEY NOT NULL,
	`notification_id` text NOT NULL,
	`kind` text NOT NULL,
	`device_id` text DEFAULT '' NOT NULL,
	`at` integer NOT NULL,
	`callback_status` text,
	`callback_attempts` integer DEFAULT 0 NOT NULL,
	`callback_next_attempt_at` integer,
	`callback_last_error` text,
	`callback_delivered_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_signal_unique` ON `notification_signal` (`notification_id`,`kind`,`device_id`);--> statement-breakpoint
CREATE INDEX `notification_signal_callback_due_idx` ON `notification_signal` (`callback_status`,`callback_next_attempt_at`);--> statement-breakpoint
CREATE TABLE `team_notification` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`sender_user_id` text NOT NULL,
	`sender_ref` text NOT NULL,
	`recipient_user_id` text,
	`idempotency_key` text,
	`request_hash` text,
	`reached` integer DEFAULT 0 NOT NULL,
	`accepted` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `team_notification_sender_idempotency_unique` ON `team_notification` (`sender_ref`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `team_notification_team_created_at_idx` ON `team_notification` (`team_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `team_notification_sender_created_at_idx` ON `team_notification` (`sender_user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `team_notification_id` text REFERENCES team_notification(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
ALTER TABLE `service` ADD `feedback_callback_url` text;--> statement-breakpoint
ALTER TABLE `service` ADD `feedback_callback_token_ciphertext` text;