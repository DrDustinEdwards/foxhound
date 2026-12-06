CREATE TABLE `render_memo` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `render_memo_created_at_idx` ON `render_memo` (`created_at`);