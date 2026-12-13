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
CREATE TABLE `ssoProvider` (
	`id` text PRIMARY KEY NOT NULL,
	`issuer` text NOT NULL,
	`oidcConfig` text,
	`samlConfig` text,
	`userId` text,
	`providerId` text NOT NULL,
	`organizationId` text,
	`domain` text NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ssoProvider_providerId_unique` ON `ssoProvider` (`providerId`);--> statement-breakpoint
CREATE INDEX `sso_provider_domain_idx` ON `ssoProvider` (`domain`);--> statement-breakpoint
CREATE INDEX `sso_provider_user_id_idx` ON `ssoProvider` (`userId`);