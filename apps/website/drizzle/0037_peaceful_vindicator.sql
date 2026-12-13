CREATE TABLE `contact_code_send` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`number_hash` text NOT NULL,
	`sent_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `contact_code_send_user_idx` ON `contact_code_send` (`user_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `contact_code_send_number_idx` ON `contact_code_send` (`number_hash`,`sent_at`);--> statement-breakpoint
CREATE TABLE `contact_phone` (
	`user_id` text PRIMARY KEY NOT NULL,
	`e164` text,
	`verified_at` integer,
	`pending_e164` text,
	`code_hash` text,
	`code_expires_at` integer,
	`code_attempts` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contact_phone_e164_unique` ON `contact_phone` (`e164`) WHERE "contact_phone"."e164" is not null;--> statement-breakpoint
CREATE TABLE `oncall_fallback_rule` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email_after_minutes` integer,
	`sms_after_minutes` integer,
	`voice_after_minutes` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `oncall_page_fallback` (
	`id` text PRIMARY KEY NOT NULL,
	`page_id` text NOT NULL,
	`user_id` text NOT NULL,
	`team_id` text NOT NULL,
	`channel` text NOT NULL,
	`status` text NOT NULL,
	`due_at` integer NOT NULL,
	`claimed_at` integer,
	`completed_at` integer,
	`reason` text,
	`provider_message_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `oncall_page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oncall_page_fallback_unique` ON `oncall_page_fallback` (`page_id`,`user_id`,`channel`);--> statement-breakpoint
CREATE INDEX `oncall_page_fallback_due_idx` ON `oncall_page_fallback` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `oncall_page_fallback_user_cap_idx` ON `oncall_page_fallback` (`user_id`,`channel`,`claimed_at`);--> statement-breakpoint
CREATE INDEX `oncall_page_fallback_team_cap_idx` ON `oncall_page_fallback` (`team_id`,`channel`,`claimed_at`);
