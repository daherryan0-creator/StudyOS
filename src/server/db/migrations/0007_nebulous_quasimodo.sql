CREATE TABLE `revision_blocks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plan_id` integer NOT NULL,
	`position` integer NOT NULL,
	`phase` text NOT NULL,
	`unit_key` text,
	`label` text DEFAULT '' NOT NULL,
	`chapter_id` integer,
	`topic_id` integer,
	`minutes` integer NOT NULL,
	`status` text DEFAULT 'todo' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`guided` integer DEFAULT false NOT NULL,
	`confidence` integer,
	`note` text DEFAULT '' NOT NULL,
	`conversation_id` integer,
	`completed_at` text,
	FOREIGN KEY (`plan_id`) REFERENCES `revision_plans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `revision_blocks_plan_idx` ON `revision_blocks` (`plan_id`);--> statement-breakpoint
CREATE TABLE `revision_plans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` integer NOT NULL,
	`exam_id` integer,
	`title` text NOT NULL,
	`exam_date` text NOT NULL,
	`minutes_available` integer NOT NULL,
	`minutes_left` integer NOT NULL,
	`chapter_ids` text DEFAULT '[]' NOT NULL,
	`weak_topic_ids` text DEFAULT '[]' NOT NULL,
	`weak_notes` text DEFAULT '[]' NOT NULL,
	`goals` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `revision_plans_course_idx` ON `revision_plans` (`course_id`);