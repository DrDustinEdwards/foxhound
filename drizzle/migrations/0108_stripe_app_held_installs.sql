CREATE TABLE `stripe_app_held_installs` (
	`id` text PRIMARY KEY NOT NULL,
	`browser_key` text NOT NULL,
	`stripe_user_id` text NOT NULL,
	`livemode` integer NOT NULL,
	`stripe_token` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_app_held_installs_browser_uq` ON `stripe_app_held_installs` (`browser_key`);