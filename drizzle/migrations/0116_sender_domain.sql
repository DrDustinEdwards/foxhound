ALTER TABLE `stripe_connections` ADD `sender_address` text;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `sender_dkim_selector` text;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `sender_dkim_public_key` text;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `sender_dkim_private_key` text;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `sender_domain_status` text;--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `sender_domain_claimed_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_connections_sender_domain_uq` ON `stripe_connections` (`sender_domain`) WHERE "stripe_connections"."sender_domain_status" <> 'pending';