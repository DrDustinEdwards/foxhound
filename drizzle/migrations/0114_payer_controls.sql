CREATE TABLE `email_opt_outs` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`email` text NOT NULL,
	`opted_out_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_opt_outs_email_account_uq` ON `email_opt_outs` (`email`,`account_id`);--> statement-breakpoint
CREATE TABLE `deleted_customers` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`stripe_customer_id` text NOT NULL,
	`deleted_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deleted_customers_account_customer_uq` ON `deleted_customers` (`account_id`,`stripe_customer_id`);--> statement-breakpoint
ALTER TABLE `stripe_connections` ADD `update_page_url` text;--> statement-breakpoint
ALTER TABLE `recovery_steps` ADD `sent_with_step_id` text;--> statement-breakpoint
CREATE INDEX `recovery_steps_sent_with_idx` ON `recovery_steps` (`sent_with_step_id`) WHERE "recovery_steps"."sent_with_step_id" is not null;--> statement-breakpoint
-- Each opt-out that names the account it was given to, now that account's alone. The rows stay in email_suppressions,
-- where the code reads them as that account's too, so nothing is lost if one is written while this deploys.
INSERT OR IGNORE INTO `email_opt_outs` (`id`, `account_id`, `email`, `opted_out_at`)
SELECT `id`, `account_id`, lower(`email`), `suppressed_at`
FROM `email_suppressions`
WHERE `reason` = 'unsubscribe' AND `account_id` IS NOT NULL AND `suppressed_at` IS NOT NULL;
