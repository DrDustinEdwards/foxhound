-- A credit line records a Stripe credit note, and its one writer always sets the note's id; this makes the database
-- refuse a credit line without one. Insert only, so no stored row is judged.
CREATE TRIGGER `billing_line_items_credit_has_note` BEFORE INSERT ON `billing_line_items`
WHEN NEW.type = 'credit' AND NEW.stripe_credit_note_id IS NULL
BEGIN
	SELECT RAISE(ABORT, 'billing_line_items row breaks its type''s shape (a credit names its Stripe credit note)');
END;
