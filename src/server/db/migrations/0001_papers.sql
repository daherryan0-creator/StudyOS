CREATE TABLE `papers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` integer NOT NULL,
	`code` text NOT NULL,
	`short` text NOT NULL,
	`name` text NOT NULL,
	`level` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'not_started' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`status_changed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `papers_course_idx` ON `papers` (`course_id`);--> statement-breakpoint
ALTER TABLE `chapters` ADD `paper_id` integer REFERENCES papers(id);--> statement-breakpoint
ALTER TABLE `exams` ADD `paper_id` integer REFERENCES papers(id);