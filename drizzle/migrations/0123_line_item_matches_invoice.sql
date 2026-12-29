-- A ledger line belongs to its invoice's account and is in its invoice's currency. Every writer already copies both from
-- the invoice; this makes the database refuse a line that does not. Insert only, so no stored row is judged, and a line
-- whose invoice is not there yet (a restore loading tables in any order) is let through.
CREATE TRIGGER `billing_line_items_matches_invoice` BEFORE INSERT ON `billing_line_items`
WHEN EXISTS (
	SELECT 1 FROM `billing_invoices`
	WHERE `id` = NEW.invoice_id AND (`account_id` <> NEW.account_id OR `currency` <> NEW.currency)
)
BEGIN
	SELECT RAISE(ABORT, 'billing_line_items row is not in its invoice''s account and currency');
END;
