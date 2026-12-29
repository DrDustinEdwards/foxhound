-- contract: replaces the mcp_calls delete trigger so the nightly retention sweep can delete a merchant's connector call log
-- after 90 days, and an account's deletion can delete that account's rows at once (younger rows of a live account and every
-- update still abort). No money table is touched. The deploy refuses a contract migration, so it is applied by hand after a
-- D1 Time Travel bookmark.
DROP TRIGGER `mcp_calls_no_delete`;--> statement-breakpoint
CREATE TRIGGER `mcp_calls_no_delete` BEFORE DELETE ON `mcp_calls`
WHEN OLD.created_at > (CAST(strftime('%s', 'now') AS INTEGER) - 90 * 86400) * 1000
	AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `id` = OLD.account_id AND `deleted_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'mcp_calls is append-only for 90 days');
END;
