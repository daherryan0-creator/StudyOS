ALTER TABLE `document_pages` ADD `label` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `document_pages` ADD `section` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `ebook_key` text DEFAULT '' NOT NULL;