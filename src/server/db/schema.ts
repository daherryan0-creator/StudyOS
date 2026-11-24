/**
 * SQLite schema (Drizzle). After changing this file run `npm run db:generate`
 * to create a new migration in ./migrations — never edit applied migrations.
 */
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type {
  ActivityKind,
  CourseColor,
  Curriculum,
  DocumentKind,
  ExamKind,
  Grounding,
  MistakeStatus,
  PageTextOrigin,
  TextStatus,
  TutorMode,
  PaperLevel,
  PaperStatus,
  ResourceKind,
  TopicStatus,
} from "../../shared/domain";
import type { BlockStatus, RevisionPhase } from "../../shared/revision";
import type { SolveOutcome, SolveStatus } from "../../shared/solve";

const createdAt = () =>
  text("created_at")
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);

/**
 * Last-change time for tables that gained `updated_at` after creation (migration 0009).
 * SQLite can't ALTER-add a column with an expression default, so the DB default is a
 * constant and the ORM fills in the current time on insert. Updates must set it explicitly.
 */
const updatedAt = () =>
  text("updated_at")
    .notNull()
    .default("")
    .$defaultFn(() => new Date().toISOString());

export const courses = sqliteTable("courses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  curriculum: text("curriculum").$type<Curriculum>().notNull(),
  name: text("name").notNull(),
  code: text("code").notNull().default(""),
  level: text("level").notNull().default(""),
  color: text("color").$type<CourseColor>().notNull().default("slate"),
  description: text("description").notNull().default(""),
  position: integer("position").notNull().default(0),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  createdAt: createdAt(),
});

/**
 * Exam components (e.g. Cambridge "Paper 4"). Only used where a course is
 * examined in separate papers; SABIS courses have none.
 */
export const papers = sqliteTable(
  "papers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    /** Official component label, e.g. "Paper 4". */
    code: text("code").notNull(),
    /** Short label for chips, e.g. "P3", "M1", "P4". */
    short: text("short").notNull(),
    name: text("name").notNull(),
    level: text("level").$type<PaperLevel>().notNull().default(""),
    status: text("status").$type<PaperStatus>().notNull().default("not_started"),
    notes: text("notes").notNull().default(""),
    position: integer("position").notNull().default(0),
    statusChangedAt: text("status_changed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("papers_course_idx").on(t.courseId)],
);

export const chapters = sqliteTable(
  "chapters",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    /** Paper that assesses this chapter (null = not paper-specific, e.g. SABIS). */
    paperId: integer("paper_id").references(() => papers.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("chapters_course_idx").on(t.courseId)],
);

export const topics = sqliteTable(
  "topics",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    chapterId: integer("chapter_id")
      .notNull()
      .references(() => chapters.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status").$type<TopicStatus>().notNull().default("not_started"),
    /** Markdown with $inline$ and $$display$$ LaTeX. */
    notes: text("notes").notNull().default(""),
    position: integer("position").notNull().default(0),
    lastStudiedAt: text("last_studied_at"),
    statusChangedAt: text("status_changed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("topics_chapter_idx").on(t.chapterId)],
);

export const resources = sqliteTable(
  "resources",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    topicId: integer("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ResourceKind>().notNull().default("link"),
    title: text("title").notNull(),
    url: text("url").notNull().default(""),
    note: text("note").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("resources_topic_idx").on(t.topicId)],
);

export const exams = sqliteTable(
  "exams",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    paperId: integer("paper_id").references(() => papers.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    kind: text("kind").$type<ExamKind>().notNull().default("test"),
    /** Calendar date YYYY-MM-DD. */
    date: text("date").notNull(),
    paper: text("paper").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("exams_date_idx").on(t.date)],
);

export const examTopics = sqliteTable(
  "exam_topics",
  {
    examId: integer("exam_id")
      .notNull()
      .references(() => exams.id, { onDelete: "cascade" }),
    topicId: integer("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.examId, t.topicId] })],
);

export const studySessions = sqliteTable(
  "study_sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    minutes: integer("minutes").notNull(),
    /** Calendar date YYYY-MM-DD the session happened on. */
    date: text("date").notNull(),
    note: text("note").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_date_idx").on(t.date)],
);

/** Append-only log used for the activity feed and study history. */
export const activity = sqliteTable(
  "activity",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").$type<ActivityKind>().notNull(),
    courseId: integer("course_id").references(() => courses.id, { onDelete: "cascade" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    /** Small JSON payload, e.g. {"from":"learning","to":"confident"}. */
    data: text("data").notNull().default("{}"),
    createdAt: createdAt(),
  },
  (t) => [index("activity_created_idx").on(t.createdAt)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// ---------------------------------------------------------------------------
// Phase 2: study materials, AI tutor conversations, mistake notebook
// ---------------------------------------------------------------------------

/** An imported file (PDF, image) or typed text, stored under data/uploads. */
export const documents = sqliteTable(
  "documents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    kind: text("kind").$type<DocumentKind>().notNull().default("notes"),
    /** Where it came from, e.g. "Textbook", "School platform", "My notebook". */
    source: text("source").notNull().default(""),
    originalName: text("original_name").notNull().default(""),
    /** File name inside data/uploads (sha256 + ext); empty for typed text. */
    storedName: text("stored_name").notNull().default(""),
    /** SABIS e-book identity "<e-book ID>@<version>" for documents captured from the viewer (dedupe key). */
    ebookKey: text("ebook_key").notNull().default(""),
    mime: text("mime").notNull(),
    size: integer("size").notNull().default(0),
    sha256: text("sha256").notNull().default(""),
    pageCount: integer("page_count").notNull().default(1),
    textStatus: text("text_status").$type<TextStatus>().notNull().default("pending"),
    textError: text("text_error").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("documents_course_idx").on(t.courseId), index("documents_sha_idx").on(t.sha256)],
);

/**
 * Student-approved "also use this document when tutoring course X", e.g. a SABIS
 * question book supporting Cambridge 9702 Paper 4. The document stays filed under
 * its own course; links only widen tutor retrieval and never touch progress stats.
 */
export const documentCourseLinks = sqliteTable(
  "document_course_links",
  {
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.courseId] }), index("document_course_links_course_idx").on(t.courseId)],
);

/** Searchable text of one page (PDF page, or the single "page" of an image/text). */
export const documentPages = sqliteTable(
  "document_pages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    page: integer("page").notNull(),
    text: text("text").notNull().default(""),
    /** pdf = embedded text layer, manual = typed by you, ai = transcribed by a vision model,
     *  ocr = recognised on this Mac (approximate for handwriting). */
    origin: text("origin").$type<PageTextOrigin>().notNull().default("pdf"),
    /** On-device recognition confidence 0–1 (origin "ocr"), or text-reconstruction confidence (origin "ebook"). */
    confidence: real("confidence"),
    /** The page number printed in the source (e-books: e.g. "71", "902"); empty = same as `page`. */
    label: text("label").notNull().default(""),
    /** Chapter / section the page belongs to (e-books), e.g. "Textbook · Chapter 2". */
    section: text("section").notNull().default(""),
    updatedAt: createdAt(),
  },
  (t) => [uniqueIndex("document_pages_doc_page_idx").on(t.documentId, t.page)],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    mode: text("mode").$type<TutorMode>().notNull().default("explain"),
    title: text("title").notNull().default("New conversation"),
    useMaterials: integer("use_materials", { mode: "boolean" }).notNull().default(true),
    /** Catalog model id chosen for this conversation (null = the default model). Switchable any time. */
    model: text("model"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("conversations_course_idx").on(t.courseId)],
);

export const messages = sqliteTable(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    conversationId: integer("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: text("content").notNull().default(""),
    mode: text("mode").$type<TutorMode>().notNull().default("explain"),
    /** JSON: number[] of image document ids attached by the student. */
    attachments: text("attachments").notNull().default("[]"),
    /** JSON: RetrievedSource[] offered to the model for this answer. */
    sources: text("sources").notNull().default("[]"),
    /** JSON: number[] — source labels the answer actually cited and that exist. */
    cited: text("cited").notNull().default("[]"),
    grounding: text("grounding").$type<Grounding>().notNull().default("none"),
    provider: text("provider").notNull().default(""),
    model: text("model").notNull().default(""),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** Estimated USD cost from reported tokens × catalog price. */
    costUsd: real("cost_usd").notNull().default(0),
    status: text("status").$type<"complete" | "error">().notNull().default("complete"),
    error: text("error").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId)],
);

/** Mistake notebook: recurring misunderstandings with simple spaced review. */
export const mistakes = sqliteTable(
  "mistakes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    summary: text("summary").notNull(),
    detail: text("detail").notNull().default(""),
    origin: text("origin").$type<"manual" | "tutor" | "solve">().notNull().default("manual"),
    status: text("status").$type<MistakeStatus>().notNull().default("open"),
    occurrences: integer("occurrences").notNull().default(1),
    reviewCount: integer("review_count").notNull().default(0),
    lastReviewedAt: text("last_reviewed_at"),
    /** Calendar date YYYY-MM-DD when it is next due for review. */
    nextReviewOn: text("next_review_on"),
    /** Consecutive unaided retest passes (shared/retest.ts); 2 resolves the mistake. */
    streak: integer("streak").notNull().default(0),
    lastResult: text("last_result").$type<"pass" | "fail" | "assisted">(),
    /** Calendar date of the last retest pass: a second pass only counts on a later day. */
    lastPassOn: text("last_pass_on"),
    createdAt: createdAt(),
  },
  (t) => [index("mistakes_course_idx").on(t.courseId)],
);

/** Ledger of every paid/local AI call (chat replies, transcriptions, tests) for cost tracking and spending guards. */
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    purpose: text("purpose").$type<"chat" | "transcribe" | "test" | "notes" | "flashcards">().notNull(),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    inputTokens: integer("input_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    /** Calendar date YYYY-MM-DD (local) for daily/monthly limits. */
    date: text("date").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("ai_usage_date_idx").on(t.provider, t.date)],
);

// ---------------------------------------------------------------- Exam Tomorrow

/** A time-boxed revision plan for one upcoming exam. */
export const revisionPlans = sqliteTable(
  "revision_plans",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    examId: integer("exam_id").references(() => exams.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Calendar date YYYY-MM-DD of the exam. */
    examDate: text("exam_date").notNull(),
    /** Study time available when the plan was made (minutes). */
    minutesAvailable: integer("minutes_available").notNull(),
    /** Time left as last told by the student (minutes); drives re-fitting. */
    minutesLeft: integer("minutes_left").notNull(),
    chapterIds: text("chapter_ids").notNull().default("[]"),
    weakTopicIds: text("weak_topic_ids").notNull().default("[]"),
    /** Weak spots typed by the student (JSON string[]). */
    weakNotes: text("weak_notes").notNull().default("[]"),
    goals: text("goals").notNull().default(""),
    status: text("status").$type<"active" | "finished">().notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("revision_plans_course_idx").on(t.courseId)],
);

/** One block of a revision plan (understand / practice / mistakes / final review). */
export const revisionBlocks = sqliteTable(
  "revision_blocks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    planId: integer("plan_id")
      .notNull()
      .references(() => revisionPlans.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    phase: text("phase").$type<RevisionPhase>().notNull(),
    unitKey: text("unit_key"),
    label: text("label").notNull().default(""),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    minutes: integer("minutes").notNull(),
    status: text("status").$type<BlockStatus>().notNull().default("todo"),
    reason: text("reason").notNull().default(""),
    guided: integer("guided", { mode: "boolean" }).notNull().default(false),
    confidence: integer("confidence"),
    note: text("note").notNull().default(""),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    completedAt: text("completed_at"),
  },
  (t) => [index("revision_blocks_plan_idx").on(t.planId)],
);


// ---------------------------------------------------------------- notes & flashcards

/** Concise revision notes for a topic or chapter: AI-drafted from the student's materials or written by hand. */
export const revisionNotes = sqliteTable(
  "revision_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Markdown with $inline$ / $$display$$ LaTeX and validated [S#] citations. */
    content: text("content").notNull().default(""),
    /** JSON: RetrievedSource[] the draft was written from. */
    sources: text("sources").notNull().default("[]"),
    /** JSON: number[] of source labels the draft cites (validated). */
    cited: text("cited").notNull().default("[]"),
    grounding: text("grounding").$type<Grounding>().notNull().default("none"),
    origin: text("origin").$type<"ai" | "manual">().notNull().default("manual"),
    /** True once the student edits an AI draft. */
    edited: integer("edited", { mode: "boolean" }).notNull().default(false),
    /** Notes mode it was generated in (shared/notes NOTE_MODES); "legacy" = the earlier short format. */
    mode: text("mode").notNull().default("legacy"),
    /** The student's focus / exclusions when generating (kept for regeneration). */
    focus: text("focus").notNull().default(""),
    /** JSON: NoteCoverageItem[] — which materials covered each subsection. */
    coverage: text("coverage").notNull().default("[]"),
    /** JSON: NoteQuality, or "" — local quality checks of the generated note. */
    quality: text("quality").notNull().default(""),
    provider: text("provider").notNull().default(""),
    model: text("model").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  },
  (t) => [index("revision_notes_course_idx").on(t.courseId)],
);

/** Flashcards with spaced-repetition state (see src/shared/srs.ts). */
export const flashcards = sqliteTable(
  "flashcards",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    noteId: integer("note_id").references(() => revisionNotes.id, { onDelete: "set null" }),
    /** Markdown + LaTeX. */
    front: text("front").notNull(),
    back: text("back").notNull(),
    origin: text("origin").$type<"manual" | "notes" | "ai">().notNull().default("manual"),
    intervalDays: integer("interval_days").notNull().default(0),
    ease: real("ease").notNull().default(2.5),
    reps: integer("reps").notNull().default(0),
    lapses: integer("lapses").notNull().default(0),
    /** Calendar date YYYY-MM-DD when the card is next due. */
    due: text("due").notNull(),
    lastReviewedAt: text("last_reviewed_at"),
    suspended: integer("suspended", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("flashcards_course_due_idx").on(t.courseId, t.due)],
);

/** Append-only log of flashcard reviews. */
export const flashcardReviews = sqliteTable(
  "flashcard_reviews",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    cardId: integer("card_id")
      .notNull()
      .references(() => flashcards.id, { onDelete: "cascade" }),
    /** 1 again, 2 hard, 3 good, 4 easy. */
    rating: integer("rating").notNull(),
    intervalDays: integer("interval_days").notNull(),
    /** Calendar date YYYY-MM-DD. */
    date: text("date").notNull(),
    reviewedAt: text("reviewed_at").notNull(),
  },
  (t) => [index("flashcard_reviews_card_idx").on(t.cardId)],
);

// ---------------------------------------------------------------- guided solving

/** One problem worked through in Guided Solve: hints used and the honest outcome. */
export const solveAttempts = sqliteTable(
  "solve_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    chapterId: integer("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
    topicId: integer("topic_id").references(() => topics.id, { onDelete: "set null" }),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    /** Set when this attempt is a targeted retest of a mistake. */
    mistakeId: integer("mistake_id").references(() => mistakes.id, { onDelete: "set null" }),
    /** "own": the student's problem (text is kept); "generated": an original question the tutor sets. */
    source: text("source").$type<"own" | "generated">().notNull(),
    problem: text("problem").notNull().default(""),
    /** Highest hint level asked for (0 none … 4 full solution). */
    highestHint: integer("highest_hint").notNull().default(0),
    hints: integer("hints").notNull().default(0),
    checks: integer("checks").notNull().default(0),
    /** active (in progress or paused) · review (answer checked, needs the student's review) · finished · abandoned (no effect). */
    status: text("status").$type<SolveStatus>().notNull().default("active"),
    outcome: text("outcome").$type<SolveOutcome>(),
    note: text("note").notNull().default(""),
    /** JSON ReferenceAnswer[]: the tutor's hidden reference answers (never sent to the browser while active). */
    referenceAnswers: text("reference_answers").notNull().default("[]"),
    /** JSON {part: answer}: the student's final answers. */
    answers: text("answers").notNull().default("{}"),
    /** JSON {part: answer}: the student's own answer key (book / mark scheme), if given. */
    answerKey: text("answer_key").notNull().default("{}"),
    /** JSON PartCheck[]: deterministic verification of each part. */
    verification: text("verification").notNull().default("[]"),
    verdict: text("verdict").$type<"correct" | "incorrect" | "review">(),
    /** How correctness was established: "verified" by calculation/answer key, or "reviewed" by the student. */
    evidence: text("evidence").$type<"verified" | "reviewed">(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: text("finished_at"),
  },
  (t) => [index("solve_attempts_course_idx").on(t.courseId), index("solve_attempts_conversation_idx").on(t.conversationId)],
);
