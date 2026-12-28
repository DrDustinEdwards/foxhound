CREATE TABLE `signup_source_holds` (
	`email_hash` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `user` ADD `signup_source` text;