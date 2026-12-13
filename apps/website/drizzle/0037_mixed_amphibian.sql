CREATE TABLE `push_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`message` text,
	`source_kind` text,
	`source_id` text,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`ticket_id` text,
	`error` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `push_delivery_due_idx` ON `push_delivery` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `push_delivery_source_idx` ON `push_delivery` (`source_kind`,`source_id`);--> statement-breakpoint
CREATE INDEX `push_delivery_created_idx` ON `push_delivery` (`created_at`);--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `delivery_started_at` integer;--> statement-breakpoint
ALTER TABLE `alarm` ADD `last_ring_status` text;--> statement-breakpoint
ALTER TABLE `alarm` ADD `last_ring_accepted` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `alarm` ADD `last_ring_reason` text;--> statement-breakpoint
ALTER TABLE `alarm` ADD `ring_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `event` ADD `delivery_started_at` integer;