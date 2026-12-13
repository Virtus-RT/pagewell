CREATE TABLE `health_heartbeat` (
	`id` text PRIMARY KEY NOT NULL,
	`beat_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `update_key` text;--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `superseded_by_id` text;--> statement-breakpoint
ALTER TABLE `agent_notification` ADD `picture_url` text;--> statement-breakpoint
CREATE INDEX `agent_notification_token_update_key_idx` ON `agent_notification` (`requester_token_id`,`update_key`) WHERE "update_key" is not null;--> statement-breakpoint
ALTER TABLE `event` ADD `update_key` text;--> statement-breakpoint
ALTER TABLE `event` ADD `superseded_by_id` text;--> statement-breakpoint
ALTER TABLE `event` ADD `picture_url` text;--> statement-breakpoint
CREATE INDEX `event_service_update_key_idx` ON `event` (`service_id`,`update_key`) WHERE "update_key" is not null;