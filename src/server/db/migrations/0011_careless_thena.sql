ALTER TABLE `mistakes` ADD `streak` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `mistakes` ADD `last_result` text;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `mistake_id` integer REFERENCES mistakes(id) ON DELETE SET NULL;