ALTER TABLE `conversations` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `revision_plans` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Until now `updatedAt` was mapped onto created_at, so created_at holds the last-change time.
-- Carry it over; the original creation times were overwritten and can't be recovered.
UPDATE `conversations` SET `updated_at` = `created_at`;--> statement-breakpoint
UPDATE `revision_plans` SET `updated_at` = `created_at`;
