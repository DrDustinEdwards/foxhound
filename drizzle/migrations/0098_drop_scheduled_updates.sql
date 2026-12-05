-- contract: Carrel holds scheduled posts and updates (Dustin, 2026-12-05), so the blog's scheduled_updates table (site-api's,
-- from 0056; 0 rows, counted 2026-12-05) goes, with the cron row of the removed blog-schedules job, now
-- site-api-maintenance. Not a money table. The deploy refuses a contract migration, so it is applied by hand.
DROP INDEX IF EXISTS `scheduled_updates_due`;--> statement-breakpoint
DROP TABLE IF EXISTS `scheduled_updates`;--> statement-breakpoint
DELETE FROM `cron_runs` WHERE `name` = 'blog-schedules';
