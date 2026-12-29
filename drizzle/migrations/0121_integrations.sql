CREATE TABLE `account_events` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`type` text NOT NULL,
	`subject_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `account_events_account_idx` ON `account_events` (`account_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `event_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`event_id` text NOT NULL,
	`integration_id` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`delivered_at` integer,
	`last_result` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`event_id`) REFERENCES `account_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_deliveries_account_idx` ON `event_deliveries` (`account_id`);--> statement-breakpoint
CREATE INDEX `event_deliveries_due_idx` ON `event_deliveries` (`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `event_deliveries_integration_idx` ON `event_deliveries` (`integration_id`);--> statement-breakpoint
CREATE INDEX `event_deliveries_event_idx` ON `event_deliveries` (`event_id`);--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`external_id` text,
	`events` text,
	`sealed_config` text NOT NULL,
	`api_key_id` text,
	`created_at` integer NOT NULL,
	`last_delivered_at` integer,
	`failing_since` integer,
	`disabled_at` integer,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`api_key_id`) REFERENCES `api_keys`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `integrations_account_idx` ON `integrations` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `integrations_kind_external_uq` ON `integrations` (`kind`,`external_id`);
--> statement-breakpoint
-- Events (app/lib/integrations). Each trigger writes inside the statement that made the change, so an event exists exactly when
-- the change does. Three days back at most: connecting Stripe reads a month of history, which is not news.
-- A migration that rebuilds one of these tables drops its triggers and must create them again (test/integrations-events.test.ts).
CREATE TRIGGER `event_payment_failed` AFTER INSERT ON `failed_payments`
WHEN NEW.is_renewal_noise = 0 AND NEW.deleted_at IS NULL AND NEW.detected_at > CAST(unixepoch() - 259200 AS INTEGER) * 1000
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.failed"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.failed', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_payment_unrecovered` AFTER UPDATE OF `status` ON `failed_payments`
WHEN NEW.status = 'failed_unrecovered' AND OLD.status <> NEW.status
  -- Turning recovery on closes payments already too old for it, which is not news. Nothing else closes a waiting one.
  AND OLD.status <> 'waiting'
  AND NOT EXISTS (SELECT 1 FROM `recovery_steps` s WHERE s.failed_payment_id = NEW.id AND s.result = 'skipped_too_old')
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.unrecovered"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.unrecovered', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_payment_stopped` AFTER UPDATE OF `status` ON `failed_payments`
WHEN NEW.status = 'cancelled' AND OLD.status <> NEW.status
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.stopped"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.stopped', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_payment_recovered` AFTER INSERT ON `recovered_payments`
WHEN NEW.deleted_at IS NULL AND NEW.recovered_at > CAST(unixepoch() - 259200 AS INTEGER) * 1000
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.recovered"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'payment.recovered', NEW.failed_payment_id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
-- From the send itself: a step says email_sent for a suppressed address too.
CREATE TRIGGER `event_payment_email_sent` AFTER UPDATE OF `status` ON `email_sends`
WHEN NEW.status = 'sent' AND OLD.status <> 'sent' AND NEW.recovery_step_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"payment.email_sent"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	SELECT lower(hex(randomblob(16))), NEW.account_id, 'payment.email_sent', s.failed_payment_id, CAST(unixepoch('subsec') * 1000 AS INTEGER)
	FROM `recovery_steps` s WHERE s.id = NEW.recovery_step_id;
END;
--> statement-breakpoint
CREATE TRIGGER `event_dispute_opened` AFTER INSERT ON `disputes`
WHEN NEW.state NOT IN ('resolved_won', 'resolved_lost', 'inquiry_closed') AND NEW.created_at > CAST(unixepoch() - 259200 AS INTEGER) * 1000
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"dispute.opened"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'dispute.opened', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_dispute_submitted` AFTER UPDATE OF `state` ON `disputes`
WHEN NEW.state = 'submitted' AND OLD.state <> NEW.state
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"dispute.submitted"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'dispute.submitted', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_dispute_won` AFTER UPDATE OF `state` ON `disputes`
WHEN NEW.state = 'resolved_won' AND OLD.state <> NEW.state
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"dispute.won"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'dispute.won', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_dispute_lost` AFTER UPDATE OF `state` ON `disputes`
WHEN NEW.state = 'resolved_lost' AND OLD.state <> NEW.state
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"dispute.lost"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'dispute.lost', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_card_expiring` AFTER INSERT ON `expiring_card_alerts`
WHEN NEW.reason = 'card_expiring' AND NEW.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"card.expiring"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'card.expiring', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_customer_won_back` AFTER UPDATE OF `reactivated_at` ON `win_back_sequences`
WHEN NEW.reactivated_at IS NOT NULL AND OLD.reactivated_at IS NULL
  AND EXISTS (SELECT 1 FROM `integrations` i WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"customer.won_back"') > 0)
BEGIN
	INSERT INTO `account_events` (`id`, `account_id`, `type`, `subject_id`, `occurred_at`)
	VALUES (lower(hex(randomblob(16))), NEW.account_id, 'customer.won_back', NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER `event_fan_out` AFTER INSERT ON `account_events`
BEGIN
	INSERT INTO `event_deliveries` (`id`, `account_id`, `event_id`, `integration_id`, `next_attempt_at`)
	SELECT lower(hex(randomblob(16))), NEW.account_id, NEW.id, i.id, NEW.occurred_at FROM `integrations` i
	WHERE i.account_id = NEW.account_id AND i.disabled_at IS NULL AND instr(i.events, '"' || NEW.type || '"') > 0;
END;
