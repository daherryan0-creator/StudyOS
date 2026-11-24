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
  "document_added",
  "mistake_logged",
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

// ---------------------------------------------------------------------------
// Phase 2: study materials
// ---------------------------------------------------------------------------

export const DOCUMENT_KINDS = [
  "textbook",
  "notes",
  "notebook_scan",
  "slides",
  "homework",
  "worksheet",
  "worked_solution",
  "question_image",
  "exam_recollection",
  "other",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DOCUMENT_KIND_LABEL: Record<DocumentKind, string> = {
  textbook: "Textbook",
  notes: "Notes",
  notebook_scan: "Notebook scan / photo",
  slides: "Lecture slides",
  homework: "Homework",
  worksheet: "Worksheet",
  worked_solution: "Worked solutions",
  question_image: "Question image",
  exam_recollection: "Exam question I remember",
  other: "Other",
};

/**
 * pending: queued for extraction · extracted: text available ·
 * needs_text: no text layer (scan/photo) — transcribe with AI or type it ·
 * failed: extraction error.
 */
export const TEXT_STATUSES = ["pending", "extracted", "needs_text", "failed"] as const;
export type TextStatus = (typeof TEXT_STATUSES)[number];
export type PageTextOrigin = "pdf" | "manual" | "ai" | "ocr" | "ebook";

/** File types accepted for upload (HEIC is converted to JPEG locally). */
export const UPLOAD_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heic",
  "text/plain": "txt",
  "text/markdown": "md",
};
export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;

/** Courses (other than its own) whose tutor may also use a document. */
export const documentLinksSchema = z.object({ courseIds: z.array(z.number().int().positive()).max(20) });

export const documentUpdateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  kind: z.enum(DOCUMENT_KINDS).optional(),
  source: z.string().trim().max(120).optional(),
  notes: z.string().max(5000).optional(),
  courseId: z.number().int().positive().optional(),
  chapterId: z.number().int().positive().nullable().optional(),
  topicId: z.number().int().positive().nullable().optional(),
});

export const textDocumentSchema = z.object({
  courseId: z.number().int().positive(),
  chapterId: z.number().int().positive().nullable().optional(),
  topicId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(300),
  kind: z.enum(DOCUMENT_KINDS).default("exam_recollection"),
  source: z.string().trim().max(120).optional().default(""),
  text: z.string().min(1).max(200_000),
});

export const pageTextSchema = z.object({ text: z.string().max(200_000) });

// ---------------------------------------------------------------------------
// Phase 2: AI tutor
// ---------------------------------------------------------------------------

export const TUTOR_MODES = ["explain", "guided", "practice", "review"] as const;
export type TutorMode = (typeof TUTOR_MODES)[number];
export const TUTOR_MODE_LABEL: Record<TutorMode, string> = {
  explain: "Explain",
  guided: "Guided Solve",
  practice: "Exam Practice",
  review: "Review My Mistakes",
};
export const TUTOR_MODE_HINT: Record<TutorMode, string> = {
  explain: "Clear explanations at your syllabus depth, with follow-ups.",
  guided: "Hints first. The full solution only when you ask for it.",
  practice: "Original exam-style questions, marked against a scheme.",
  review: "Revisit the misunderstandings in your mistake notebook.",
};

/** materials = cites your imported material; general = general knowledge only. */
export const GROUNDINGS = ["materials", "general", "none"] as const;
export type Grounding = (typeof GROUNDINGS)[number];

export const AI_CONSENT_SCOPES = ["chat", "materials", "images"] as const;
export type AiConsentScope = (typeof AI_CONSENT_SCOPES)[number];

export const conversationCreateSchema = z.object({
  courseId: z.number().int().positive(),
  chapterId: z.number().int().positive().nullable().optional(),
  topicId: z.number().int().positive().nullable().optional(),
  mode: z.enum(TUTOR_MODES).default("explain"),
  title: z.string().trim().max(200).optional(),
  useMaterials: z.boolean().optional(),
  model: z.string().trim().min(1).max(80).nullable().optional(),
});
export const conversationUpdateSchema = z.object({
  /** Catalog model id; null = use the default model. Switching keeps all history. */
  model: z.string().trim().min(1).max(80).nullable().optional(),
  mode: z.enum(TUTOR_MODES).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  useMaterials: z.boolean().optional(),
});
export const sendMessageSchema = z.object({
  content: z.string().trim().min(1).max(20_000),
  imageDocumentIds: z.array(z.number().int().positive()).max(6).optional(),
  /** Guided Solve: the student explicitly asked for the full worked solution. */
  revealSolution: z.boolean().optional(),
  /** Guided Solve: the hint level the student asked for (4 = full solution). */
  hintLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  /** Guided Solve: the student asked for their working to be checked. */
  check: z.boolean().optional(),
});
export const consentSchema = z.object({
  provider: z.string().min(1).max(40),
  scopes: z.array(z.enum(AI_CONSENT_SCOPES)).min(1),
});
export const defaultModelSchema = z.object({ model: z.string().trim().min(1).max(80) });

// ---------------------------------------------------------------------------
// Phase 2: mistake notebook
// ---------------------------------------------------------------------------

export const MISTAKE_STATUSES = ["open", "resolved"] as const;
export type MistakeStatus = (typeof MISTAKE_STATUSES)[number];
/** Days until the next review after the n-th successful review. */
export const REVIEW_INTERVALS = [1, 3, 7, 14, 30] as const;
export function nextReviewDate(today: string, reviewCount: number): string {
  const i = Math.min(reviewCount, REVIEW_INTERVALS.length - 1);
  return addDays(today, REVIEW_INTERVALS[i]!);
}

export const mistakeCreateSchema = z.object({
  courseId: z.number().int().positive(),
  topicId: z.number().int().positive().nullable().optional(),
  conversationId: z.number().int().positive().nullable().optional(),
  summary: z.string().trim().min(1).max(300),
  detail: z.string().max(5000).optional().default(""),
});
export const mistakeUpdateSchema = z.object({
  summary: z.string().trim().min(1).max(300).optional(),
  detail: z.string().max(5000).optional(),
  status: z.enum(MISTAKE_STATUSES).optional(),
  topicId: z.number().int().positive().nullable().optional(),
  /** Mark one review done: bumps reviewCount and schedules the next one. */
  reviewed: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Exam Tomorrow
// ---------------------------------------------------------------------------

export const revisionPlanCreateSchema = z
  .object({
    courseId: z.number().int().positive(),
    /** An exam already in StudyOS… */
    examId: z.number().int().positive().nullable().optional(),
    /** …or a new one to add. */
    newExam: z
      .object({ title, date: isoDate, paperId: z.number().int().positive().nullable().optional() })
      .nullable()
      .optional(),
    chapterIds: z.array(z.number().int().positive()).max(60).default([]),
    weakTopicIds: z.array(z.number().int().positive()).max(60).default([]),
    weakNotes: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
    hours: z.number().min(0.5).max(16),
    goals: z.string().max(2000).default(""),
  })
  .refine((v) => v.examId || v.newExam, { message: "Choose an exam or add a new one" })
  .refine((v) => v.chapterIds.length + v.weakTopicIds.length + v.weakNotes.length > 0, {
    message: "Choose at least one chapter or weak spot",
  });

export const blockCompleteSchema = z.object({
  confidence: z.number().int().min(1).max(5),
  minutesSpent: z.number().int().min(1).max(600).optional(),
  note: z.string().max(2000).optional().default(""),
});

export const timeLeftSchema = z.object({ hoursLeft: z.number().min(0).max(16) });


// ------------------------------------------------------- notes & flashcards

const optId = z.number().int().positive().nullable().optional();
export const noteCreateSchema = z.object({
  courseId: z.number().int().positive(),
  chapterId: optId,
  topicId: optId,
  title: z.string().trim().min(1).max(160),
  content: z.string().max(40000).default(""),
});
export const noteUpdateSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  content: z.string().max(40000).optional(),
});
/** Draft concise notes with AI from this course's materials (nothing saved until it succeeds). */
export const noteDraftSchema = z
  .object({
    courseId: z.number().int().positive(),
    chapterId: optId,
    topicId: optId,
    /** Optional extra focus from the student, e.g. "derivations only", "not 2.3". */
    focus: z.string().trim().max(300).default(""),
    /** Notes mode (shared/notes NOTE_MODES). */
    mode: z.enum(["full", "last_minute", "formula_sheet", "weakness"]).default("full"),
    /** Subsections to leave out, by number or name, in addition to those outside the exam's scope. */
    exclude: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
    /** Catalog model id; null = default model. */
    model: z.string().max(200).nullable().optional(),
  })
  .refine((v) => v.chapterId || v.topicId, { message: "Choose a chapter or topic" });

const cardText = z.string().trim().min(1).max(2000);
export const cardCreateSchema = z.object({
  courseId: z.number().int().positive(),
  chapterId: optId,
  topicId: optId,
  noteId: optId,
  origin: z.enum(["manual", "notes", "ai"]).default("manual"),
  cards: z.array(z.object({ front: cardText, back: cardText })).min(1).max(60),
});
export const cardUpdateSchema = z.object({
  front: cardText.optional(),
  back: cardText.optional(),
  suspended: z.boolean().optional(),
});
export const cardReviewSchema = z.object({ rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) });
/** Suggest cards from a note: on this Mac (pattern-based) or with AI. Nothing is saved. */
export const cardSuggestSchema = z.object({
  noteId: z.number().int().positive(),
  /** Only this section of the note (0-based "## " section). */
  section: z.number().int().min(0).optional(),
  ai: z.boolean().default(false),
  model: z.string().max(200).nullable().optional(),
});

// ------------------------------------------------------------ guided solving

export const solveStartSchema = z
  .object({
    courseId: z.number().int().positive(),
    chapterId: z.number().int().positive().nullable().optional(),
    topicId: z.number().int().positive().nullable().optional(),
    /** "own": the student's problem; "generated": ask the tutor for an original question. */
    source: z.enum(["own", "generated"]),
    problem: z.string().trim().max(8000).default(""),
    attempt: z.string().trim().max(8000).default(""),
  })
  .refine((v) => v.source === "generated" || v.problem.length > 0, { message: "Type or paste the problem", path: ["problem"] })
  .refine((v) => v.source === "own" || v.chapterId || v.topicId, { message: "Choose a chapter or topic for the question", path: ["topicId"] });
const partMap = z.record(z.string().max(12), z.string().max(2000));
/** Submit final answers for checking (by calculation, against the hidden reference or the student's answer key). */
export const solveSubmitSchema = z.object({
  answers: partMap.refine((m) => Object.values(m).some((v) => v.trim()), { message: "Enter your final answer" }),
  /** Optional answer key from the book / mark scheme: trusted over the tutor's reference. */
  answerKey: partMap.default({}),
  note: z.string().trim().max(1000).default(""),
});
/** The student's decision on an answer flagged for review (after checking the working / mark scheme). */
export const solveReviewSchema = z.object({ correct: z.boolean(), note: z.string().trim().max(1000).default("") });

export const noteSectionActionSchema = z.object({
  action: z.enum(["regenerate", "more_detail"]),
  model: z.string().max(200).nullable().optional(),
});
