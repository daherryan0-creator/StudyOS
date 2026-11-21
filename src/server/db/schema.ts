/**
 * SQLite schema (Drizzle). After changing this file run `npm run db:generate`
 * to create a new migration in ./migrations — never edit applied migrations.
 */
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type {
  ActivityKind,
  CourseColor,
  Curriculum,
  ExamKind,
  PaperLevel,
  PaperStatus,
  ResourceKind,
  TopicStatus,
} from "../../shared/domain";

const createdAt = () =>
  text("created_at")
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);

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
