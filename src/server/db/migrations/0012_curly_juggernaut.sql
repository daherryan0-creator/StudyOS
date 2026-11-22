ALTER TABLE `mistakes` ADD `last_pass_on` text;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `reference_answers` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `answers` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `answer_key` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `verification` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `verdict` text;--> statement-breakpoint
ALTER TABLE `solve_attempts` ADD `evidence` text;