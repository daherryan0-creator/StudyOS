ALTER TABLE `revision_notes` ADD `mode` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `revision_notes` ADD `focus` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `revision_notes` ADD `coverage` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `revision_notes` ADD `quality` text DEFAULT '' NOT NULL;