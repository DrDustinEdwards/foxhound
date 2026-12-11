ALTER TABLE `stripe_app_link_claims` ADD `code` text;--> statement-breakpoint
ALTER TABLE `stripe_app_link_claims` ADD `code_attempts` integer DEFAULT 0 NOT NULL;