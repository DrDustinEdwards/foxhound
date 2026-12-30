ALTER TABLE `event_deliveries` ADD `message_ref` text;--> statement-breakpoint
CREATE INDEX `account_events_subject_idx` ON `account_events` (`subject_id`);--> statement-breakpoint
-- A recovery moved on: a step ran, or a payment that was waiting its turn started. Only a Slack channel listens
-- (app/lib/integrations/events.ts PROGRESS). Rebuilding either table drops these with 0121's.
CREATE TRIGGER `event_payment_step_ran` AFTER UPDATE OF `executed_at` ON `recovery_steps`
WHEN NEW.executed_at IS NOT NULL AND OLD.executed_at IS NULL
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.progress"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.progress', NEW.failed_payment_id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_payment_started` AFTER UPDATE OF `status` ON `failed_payments`
WHEN NEW.status = 'active' AND OLD.status <> NEW.status
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.progress"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.progress', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
