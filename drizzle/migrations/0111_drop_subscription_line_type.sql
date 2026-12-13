-- contract: nothing creates or reads a subscription line item (Foxhound has no subscription of its own), so the type is removed from the check and the triggers.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_billing_line_items` (
	`id` text PRIMARY KEY NOT NULL,
	`invoice_id` text NOT NULL,
	`account_id` text NOT NULL,
	`type` text NOT NULL,
	`currency` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`fee_cents` integer,
	`recovered_payment_id` text,
	`dispute_id` text,
	`admin_audit_log_id` text,
	`description` text,
	`created_at` integer NOT NULL,
	`stripe_credit_note_id` text,
	`credits_line_item_id` text,
	`refunded_cents` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`invoice_id`) REFERENCES `billing_invoices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recovered_payment_id`) REFERENCES `recovered_payments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`dispute_id`) REFERENCES `disputes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`admin_audit_log_id`) REFERENCES `admin_audit_log`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "billing_line_items_type_ck" CHECK("__new_billing_line_items"."type" in ('recovery_fee', 'dispute_fee', 'adjustment', 'credit')),
	CONSTRAINT "billing_line_items_credit_shape_ck" CHECK(("__new_billing_line_items"."type" = 'credit') = ("__new_billing_line_items"."credits_line_item_id" is not null)),
	CONSTRAINT "billing_line_items_adjustment_audit_ck" CHECK("__new_billing_line_items"."type" != 'adjustment' or "__new_billing_line_items"."admin_audit_log_id" is not null)
);
--> statement-breakpoint
INSERT INTO `__new_billing_line_items`("id", "invoice_id", "account_id", "type", "currency", "amount_cents", "fee_cents", "recovered_payment_id", "dispute_id", "admin_audit_log_id", "description", "created_at", "stripe_credit_note_id", "credits_line_item_id", "refunded_cents") SELECT "id", "invoice_id", "account_id", "type", "currency", "amount_cents", "fee_cents", "recovered_payment_id", "dispute_id", "admin_audit_log_id", "description", "created_at", "stripe_credit_note_id", "credits_line_item_id", "refunded_cents" FROM `billing_line_items`;--> statement-breakpoint
DROP TABLE `billing_line_items`;--> statement-breakpoint
ALTER TABLE `__new_billing_line_items` RENAME TO `billing_line_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `billing_line_items_invoice_idx` ON `billing_line_items` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `billing_line_items_account_idx` ON `billing_line_items` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_line_items_recovery_uq` ON `billing_line_items` (`recovered_payment_id`) WHERE "billing_line_items"."recovered_payment_id" is not null and "billing_line_items"."type" = 'recovery_fee';--> statement-breakpoint
CREATE UNIQUE INDEX `billing_line_items_dispute_uq` ON `billing_line_items` (`dispute_id`) WHERE "billing_line_items"."dispute_id" is not null and "billing_line_items"."type" = 'dispute_fee';--> statement-breakpoint
CREATE UNIQUE INDEX `billing_line_items_credits_line_uq` ON `billing_line_items` (`credits_line_item_id`);
--> statement-breakpoint
-- The rebuild drops the migration 0101 triggers with the old table; recreate them without the subscription type.
CREATE TRIGGER `billing_line_items_shape_insert` BEFORE INSERT ON `billing_line_items`
WHEN (NEW.type = 'recovery_fee' AND (NEW.recovered_payment_id IS NULL OR NEW.dispute_id IS NOT NULL))
  OR (NEW.type = 'dispute_fee' AND (NEW.dispute_id IS NULL OR NEW.recovered_payment_id IS NOT NULL))
  OR (NEW.type IN ('recovery_fee', 'dispute_fee') AND NEW.amount_cents < 0)
  OR (NEW.type = 'credit' AND NEW.amount_cents > 0)
  OR NEW.refunded_cents < 0
  OR (NEW.type != 'recovery_fee' AND NEW.refunded_cents != 0)
BEGIN
	SELECT RAISE(ABORT, 'billing_line_items row breaks its type''s shape (evidence FK, amount sign or refunded_cents)');
END;
--> statement-breakpoint
CREATE TRIGGER `billing_line_items_shape_update` BEFORE UPDATE ON `billing_line_items`
WHEN (NEW.type = 'recovery_fee' AND (NEW.recovered_payment_id IS NULL OR NEW.dispute_id IS NOT NULL))
  OR (NEW.type = 'dispute_fee' AND (NEW.dispute_id IS NULL OR NEW.recovered_payment_id IS NOT NULL))
  OR (NEW.type IN ('recovery_fee', 'dispute_fee') AND NEW.amount_cents < 0)
  OR (NEW.type = 'credit' AND NEW.amount_cents > 0)
  OR NEW.refunded_cents < 0
  OR (NEW.type != 'recovery_fee' AND NEW.refunded_cents != 0)
BEGIN
	SELECT RAISE(ABORT, 'billing_line_items row breaks its type''s shape (evidence FK, amount sign or refunded_cents)');
END;
