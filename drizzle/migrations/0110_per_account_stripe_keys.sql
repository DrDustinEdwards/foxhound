-- contract: drops the unique keys on a Stripe id alone across every account (webhook_events_stripe_event_uq 0000, failed_payments_active_invoice_uq 0003, disputes_stripe_dispute_uq, dispute_balance_transactions_bt_uq, win_back_sequences_subscription_uq, subscription_changes_event_kind_uq) and recreates each with account_id in it. While the old ones stand, a Stripe account linked again to a new Foxhound account (the earlier one removed or disconnected) cannot take the events, failed payments, disputes, win-backs or subscription changes the earlier account recorded: its history import brings in none of them. A claim with no account stays once per event (webhook_events_unrouted_event_uq). Every read of these tables is already by account. The code live when this runs names the new keys in REPLAY_KEYS (app/lib/money/serializer.ts) and inserts balance transactions with no conflict target, so it reads a replay the same before and after.
DROP INDEX `dispute_balance_transactions_bt_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `dispute_balance_transactions_account_bt_uq` ON `dispute_balance_transactions` (`account_id`,`stripe_balance_transaction_id`);--> statement-breakpoint
DROP INDEX `disputes_stripe_dispute_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `disputes_account_stripe_dispute_uq` ON `disputes` (`account_id`,`stripe_dispute_id`);--> statement-breakpoint
DROP INDEX `failed_payments_active_invoice_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `failed_payments_account_active_invoice_uq` ON `failed_payments` (`account_id`,`stripe_invoice_id`) WHERE "failed_payments"."status" = 'active';--> statement-breakpoint
DROP INDEX `win_back_sequences_subscription_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `win_back_sequences_account_subscription_uq` ON `win_back_sequences` (`account_id`,`stripe_subscription_id`);--> statement-breakpoint
DROP INDEX `subscription_changes_event_kind_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `subscription_changes_account_event_kind_uq` ON `subscription_changes` (`account_id`,`stripe_event_id`,`kind`);--> statement-breakpoint
DROP INDEX `webhook_events_stripe_event_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_account_event_uq` ON `webhook_events` (`stripe_event_id`,`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_unrouted_event_uq` ON `webhook_events` (`stripe_event_id`) WHERE "webhook_events"."account_id" is null;