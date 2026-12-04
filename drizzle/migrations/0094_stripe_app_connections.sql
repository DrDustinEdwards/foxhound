ALTER TABLE `stripe_connections` ADD `kind` text DEFAULT 'oauth' NOT NULL;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `livemode` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_connections_live_stripe_account_mode_uq` ON `stripe_connections` (`stripe_user_id`,`livemode`) WHERE "stripe_connections"."disconnected_at" is null;