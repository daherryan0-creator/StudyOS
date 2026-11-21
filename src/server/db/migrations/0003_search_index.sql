-- Full-text search over document page text (SQLite FTS5, local).
-- One row per chunk of a page; kept in sync by src/server/materials/index.ts.
CREATE VIRTUAL TABLE `doc_chunks_fts` USING fts5(
	`text`,
	`document_id` UNINDEXED,
	`page` UNINDEXED,
	`chunk` UNINDEXED,
	tokenize = 'porter unicode61 remove_diacritics 2'
);
