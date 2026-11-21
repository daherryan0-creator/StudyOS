/**
 * Core domain vocabulary shared by the server and the web UI.
 * Keep this file free of runtime dependencies other than zod.
 */
import { z } from "zod";

export const CURRICULA = ["sabis", "cambridge"] as const;
export type Curriculum = (typeof CURRICULA)[number];

export const CURRICULUM_LABEL: Record<Curriculum, string> = {
  sabis: "SABIS",
  cambridge: "Cambridge",
};

/** Mastery ladder for a topic. Order matters: it is the progression. */
export const TOPIC_STATUSES = ["not_started", "learning", "reviewing", "confident"] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export const TOPIC_STATUS_LABEL: Record<TopicStatus, string> = {
  not_started: "Not started",
  learning: "Learning",
  reviewing: "Reviewing",
  confident: "Confident",
};

/** Weight each status contributes to a progress percentage. */
export const TOPIC_STATUS_WEIGHT: Record<TopicStatus, number> = {
  not_started: 0,
  learning: 1 / 3,
  reviewing: 2 / 3,
  confident: 1,
};

/**
 * Status of an exam component (paper). Completed and not-sitting papers keep
 * their topics/notes for reference but drop out of active progress, exam
 * coverage, deadlines and "needs attention".
 */
export const PAPER_STATUSES = ["not_started", "in_progress", "completed", "not_sitting"] as const;
export type PaperStatus = (typeof PAPER_STATUSES)[number];
export const PAPER_STATUS_LABEL: Record<PaperStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  not_sitting: "Not sitting",
};
export const isPaperActive = (s: PaperStatus | null | undefined) =>
  s == null || s === "not_started" || s === "in_progress";

export const PAPER_LEVELS = ["AS", "A2", ""] as const;
export type PaperLevel = (typeof PAPER_LEVELS)[number];

export const EXAM_KINDS =["quiz", "test", "midterm", "final", "mock", "official"] as const;
export type ExamKind = (typeof EXAM_KINDS)[number];
export const EXAM_KIND_LABEL: Record<ExamKind, string> = {
  quiz: "Quiz",
  test: "Test",
  midterm: "Midterm",
  final: "Final",
  mock: "Mock",
  official: "Official exam",
};

export const RESOURCE_KINDS = ["link", "book", "video", "note"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** Named course palette. Colours are resolved in CSS so they adapt to light/dark. */
export const COURSE_COLORS = [
  "amber",
  "coral",
  "rose",
  "violet",
  "indigo",
  "sky",
  "teal",
  "moss",
  "slate",
] as const;
export type CourseColor = (typeof COURSE_COLORS)[number];

export const ACTIVITY_KINDS = [
  "paper_status",
  "course_created",
  "topic_status",
  "session_logged",
  "exam_created",
  "outline_imported",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

// ---------------------------------------------------------------------------
// Progress maths
// ---------------------------------------------------------------------------

export type StatusCounts = Record<TopicStatus, number>;

export function emptyCounts(): StatusCounts {
  return { not_started: 0, learning: 0, reviewing: 0, confident: 0 };
}

export function countStatuses(statuses: Iterable<TopicStatus>): StatusCounts {
  const c = emptyCounts();
  for (const s of statuses) c[s] += 1;
  return c;
}

export function totalTopics(c: StatusCounts): number {
  return c.not_started + c.learning + c.reviewing + c.confident;
}

/** Weighted mastery in [0, 1]. Zero topics → 0. */
export function masteryOf(c: StatusCounts): number {
  const total = totalTopics(c);
  if (total === 0) return 0;
  let sum = 0;
  for (const s of TOPIC_STATUSES) sum += c[s] * TOPIC_STATUS_WEIGHT[s];
  return sum / total;
}

export function nextStatus(s: TopicStatus): TopicStatus {
  const i = TOPIC_STATUSES.indexOf(s);
  return TOPIC_STATUSES[(i + 1) % TOPIC_STATUSES.length]!;
}

// ---------------------------------------------------------------------------
// Dates (exam dates are plain calendar dates, "YYYY-MM-DD", no timezone)
// ---------------------------------------------------------------------------

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export function todayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Whole calendar days from `from` to `to` (both YYYY-MM-DD). Negative if past. */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

export function addDays(date: string, n: number): string {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Outline import: turn pasted text into chapters → topics
// ---------------------------------------------------------------------------

export interface ParsedChapter {
  title: string;
  topics: string[];
}

/**
 * Parse a pasted outline. Rules:
 *  - Unindented lines (or "# Heading") start a chapter.
 *  - Indented lines, or lines starting with -, *, •, or "1.2" style numbering, are topics.
 *  - Blank lines are ignored. Leading bullets/numbers are stripped from titles.
 */
export function parseOutline(text: string): ParsedChapter[] {
  const chapters: ParsedChapter[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const indented = /^(\s{2,}|\t)/.test(raw);
    const line = raw.trim();
    const isBullet = /^[-*•–]\s+/.test(line);
    const isSubNumber = /^\d+\.\d+[.)]?\s+/.test(line);
    const isHeading = /^#{1,3}\s+/.test(line);
    const title = line
      .replace(/^#{1,3}\s+/, "")
      .replace(/^[-*•–]\s+/, "")
      .replace(/^(chapter|unit|topic)\s+\d+[:.)-]?\s*/i, "")
      .replace(/^\d+(\.\d+)*[.):-]?\s+/, "")
      .trim();
    if (!title) continue;
    const isTopic = !isHeading && (indented || isBullet || isSubNumber);
    if (isTopic && chapters.length > 0) {
      chapters[chapters.length - 1]!.topics.push(title.slice(0, 200));
    } else {
      chapters.push({ title: title.slice(0, 200), topics: [] });
    }
  }
  return chapters;
}

// ---------------------------------------------------------------------------
// Request validation schemas
// ---------------------------------------------------------------------------

const title = z.string().trim().min(1, "Required").max(200);

export const courseCreateSchema = z.object({
  curriculum: z.enum(CURRICULA),
  name: title,
  code: z.string().trim().max(40).optional().default(""),
  level: z.string().trim().max(60).optional().default(""),
  color: z.enum(COURSE_COLORS).default("slate"),
  description: z.string().max(2000).optional().default(""),
});
export const courseUpdateSchema = z.object({
  curriculum: z.enum(CURRICULA).optional(),
  name: title.optional(),
  code: z.string().trim().max(40).optional(),
  level: z.string().trim().max(60).optional(),
  color: z.enum(COURSE_COLORS).optional(),
  description: z.string().max(2000).optional(),
  archived: z.boolean().optional(),
});

export const chapterCreateSchema = z.object({ title, description: z.string().max(2000).optional() });
export const chapterUpdateSchema = z.object({
  title: title.optional(),
  description: z.string().max(2000).optional(),
});

export const topicCreateSchema = z.object({ title });
export const topicUpdateSchema = z.object({
  title: title.optional(),
  status: z.enum(TOPIC_STATUSES).optional(),
  notes: z.string().max(100_000).optional(),
});

export const reorderSchema = z.object({ ids: z.array(z.number().int().positive()).min(1) });

export const outlineImportSchema = z.object({ text: z.string().min(1).max(50_000) });

const urlField = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => u === "" || /^https?:\/\//i.test(u), "Links must start with http:// or https://");

export const resourceCreateSchema = z.object({
  kind: z.enum(RESOURCE_KINDS).default("link"),
  title,
  url: urlField.optional().default(""),
  note: z.string().max(2000).optional().default(""),
});
export const resourceUpdateSchema = z.object({
  kind: z.enum(RESOURCE_KINDS).optional(),
  title: title.optional(),
  url: urlField.optional(),
  note: z.string().max(2000).optional(),
});

export const paperUpdateSchema = z.object({
  status: z.enum(PAPER_STATUSES).optional(),
  notes: z.string().max(2000).optional(),
  name: z.string().trim().min(1).max(120).optional(),
});

export const examCreateSchema = z.object({
  courseId: z.number().int().positive(),
  paperId: z.number().int().positive().nullable().optional(),
  title,
  kind: z.enum(EXAM_KINDS).default("test"),
  date: isoDate,
  paper: z.string().trim().max(120).optional().default(""),
  notes: z.string().max(5000).optional().default(""),
  topicIds: z.array(z.number().int().positive()).optional(),
});
export const examUpdateSchema = z.object({
  courseId: z.number().int().positive().optional(),
  paperId: z.number().int().positive().nullable().optional(),
  title: title.optional(),
  kind: z.enum(EXAM_KINDS).optional(),
  date: isoDate.optional(),
  paper: z.string().trim().max(120).optional(),
  notes: z.string().max(5000).optional(),
  topicIds: z.array(z.number().int().positive()).optional(),
});

export const sessionCreateSchema = z.object({
  courseId: z.number().int().positive(),
  topicId: z.number().int().positive().nullable().optional(),
  minutes: z.number().int().min(1).max(24 * 60),
  date: isoDate.optional(),
  note: z.string().max(2000).optional().default(""),
});
