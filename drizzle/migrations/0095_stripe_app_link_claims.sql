CREATE TABLE `stripe_app_link_claims` (
	`id` text PRIMARY KEY NOT NULL,
	`stripe_user_id` text NOT NULL,
	`livemode` integer NOT NULL,
	`user_id` text NOT NULL,
	`active_account_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_app_link_claims_install_uq` ON `stripe_app_link_claims` (`stripe_user_id`,`livemode`);