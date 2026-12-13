CREATE TABLE `health_heartbeat` (
	`id` text PRIMARY KEY NOT NULL,
	`beat_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `heartbeat` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`token_hash` text NOT NULL,
	`period_seconds` integer NOT NULL,
	`grace_seconds` integer NOT NULL,
	`oncall_group_id` text,
	`urgency` text,
	`alert_if_never_pinged` integer DEFAULT false NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`last_ping_at` integer,
	`last_ping_status` text,
	`last_ping_message` text,
	`ping_count` integer DEFAULT 0 NOT NULL,
	`deadline_at` integer,
	`down_since` integer,
	`next_alert_at` integer,
	`alert_count` integer DEFAULT 0 NOT NULL,
	`last_alert_at` integer,
	`recovered_at` integer,
	`window_started_at` integer,
	`window_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`oncall_group_id`) REFERENCES `oncall_group`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `heartbeat_token_hash_unique` ON `heartbeat` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `heartbeat_user_name_unique` ON `heartbeat` (`user_id`,`normalized_name`);--> statement-breakpoint
CREATE INDEX `heartbeat_deadline_idx` ON `heartbeat` (`deadline_at`);--> statement-breakpoint
CREATE INDEX `heartbeat_next_alert_idx` ON `heartbeat` (`next_alert_at`);--> statement-breakpoint
CREATE INDEX `heartbeat_recovered_idx` ON `heartbeat` (`recovered_at`);--> statement-breakpoint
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
CREATE TABLE `quiet_digest` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`service_id` text NOT NULL,
	`interval_minutes` integer NOT NULL,
	`window_ends_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`service_id`) REFERENCES `service`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiet_digest_service_unique` ON `quiet_digest` (`user_id`,`service_id`);--> statement-breakpoint
CREATE TABLE `quiet_held` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`reason` text NOT NULL,
	`notification_kind` text NOT NULL,
	`notification_id` text NOT NULL,
	`service_id` text,
	`source_name` text NOT NULL,
	`release_at` integer,
	`claimed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiet_held_notification_unique` ON `quiet_held` (`notification_kind`,`notification_id`);--> statement-breakpoint
CREATE INDEX `quiet_held_due_idx` ON `quiet_held` (`release_at`,`claimed_at`);--> statement-breakpoint
CREATE INDEX `quiet_held_user_idx` ON `quiet_held` (`user_id`,`reason`);--> statement-breakpoint
CREATE TABLE `quiet_mute` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`until` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiet_mute_target_unique` ON `quiet_mute` (`user_id`,`kind`,`target_id`);--> statement-breakpoint
CREATE TABLE `quiet_preference` (
	`user_id` text PRIMARY KEY NOT NULL,
	`snoozed_until` integer,
	`quiet_start` text,
	`quiet_end` text,
	`quiet_timezone` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `scheduled_send` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_id` text NOT NULL,
	`key` text,
	`payload` text NOT NULL,
	`send_at` integer NOT NULL,
	`next_run_at` integer,
	`recurrence` text,
	`ends_at` integer,
	`max_runs` integer,
	`run_count` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`lease_until` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_run_at` integer,
	`last_notification_id` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_id`) REFERENCES `api_token`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scheduled_send_due_idx` ON `scheduled_send` (`status`,`next_run_at`);--> statement-breakpoint
CREATE INDEX `scheduled_send_user_status_idx` ON `scheduled_send` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `scheduled_send_user_key_idx` ON `scheduled_send` (`user_id`,`key`);--> statement-breakpoint
CREATE TABLE `server_secret` (
	`name` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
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
ALTER TABLE `agent_notification` ADD `update_key` text;--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `superseded_by_id` text;--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `picture_url` text;--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `team_notification_id` text REFERENCES team_notification(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `agent_notification_token_update_key_idx` ON `agent_notification` (`requester_token_id`,`update_key`) WHERE "update_key" is not null;--> statement-breakpoint
ALTER TABLE `event` ADD `update_key` text;--> statement-breakpoint
ALTER TABLE `event` ADD `superseded_by_id` text;--> statement-breakpoint
ALTER TABLE `event` ADD `picture_url` text;--> statement-breakpoint
CREATE INDEX `event_service_update_key_idx` ON `event` (`service_id`,`update_key`) WHERE "update_key" is not null;--> statement-breakpoint
ALTER TABLE `service` ADD `feedback_callback_url` text;--> statement-breakpoint
ALTER TABLE `service` ADD `feedback_callback_token_ciphertext` text;