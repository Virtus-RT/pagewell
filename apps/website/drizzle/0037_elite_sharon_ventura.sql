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
CREATE INDEX `scheduled_send_user_key_idx` ON `scheduled_send` (`user_id`,`key`);
