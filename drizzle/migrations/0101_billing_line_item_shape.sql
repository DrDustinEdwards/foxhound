CREATE TRIGGER `billing_line_items_shape_insert` BEFORE INSERT ON `billing_line_items`
WHEN (NEW.type = 'recovery_fee' AND (NEW.recovered_payment_id IS NULL OR NEW.dispute_id IS NOT NULL))
  OR (NEW.type = 'dispute_fee' AND (NEW.dispute_id IS NULL OR NEW.recovered_payment_id IS NOT NULL))
  OR (NEW.type IN ('recovery_fee', 'dispute_fee', 'subscription') AND NEW.amount_cents < 0)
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
  OR (NEW.type IN ('recovery_fee', 'dispute_fee', 'subscription') AND NEW.amount_cents < 0)
  OR (NEW.type = 'credit' AND NEW.amount_cents > 0)
  OR NEW.refunded_cents < 0
  OR (NEW.type != 'recovery_fee' AND NEW.refunded_cents != 0)
BEGIN
	SELECT RAISE(ABORT, 'billing_line_items row breaks its type''s shape (evidence FK, amount sign or refunded_cents)');
END;
