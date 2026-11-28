import type { BlockStatus, RevisionPhase } from "./revision";
/** Response shapes returned by the StudyOS JSON API (`/api/*`). */
import type { CatalogModel } from "./models";
import type { NoteCoverageItem, NoteQuality } from "./notes";
import type {
  ActivityKind,
  AiConsentScope,
  DocumentKind,
  Grounding,
  MistakeStatus,
  PageTextOrigin,
  TextStatus,
  TutorMode,
  CourseColor,
  Curriculum,
  ExamKind,
  PaperLevel,
  PaperStatus,
  ResourceKind,
  StatusCounts,
  TopicStatus,
} from "./domain";

export interface CourseRef {
  id: number;
  name: string;
  code: string;
  curriculum: Curriculum;
  color: CourseColor;
}

export interface Coverage {
  total: number;
  counts: StatusCounts;
  mastery: number;
}

export interface PaperRef {
  id: number;
  code: string;
  short: string;
  name: string;
  status: PaperStatus;
}

export interface Paper extends PaperRef {
  courseId: number;
  level: PaperLevel;
  notes: string;
  position: number;
  statusChangedAt: string | null;
  /** All topics in chapters assessed by this paper. */
  counts: StatusCounts;
  mastery: number;
}

export interface Exam {
  id: number;
  courseId: number;
  paperId: number | null;
  /** Linked Cambridge component, if any (the free-text `paper` field is separate). */
  component: PaperRef | null;
  /** False when the date has passed or its paper is completed / not sitting. */
  active: boolean;
  title: string;
  kind: ExamKind;
  date: string;
  paper: string;
  notes: string;
  daysLeft: number;
  topicIds: number[];
  coverage: Coverage;
}

export interface ExamWithCourse extends Exam {
  course: CourseRef;
}

export interface CourseSummary extends CourseRef {
  level: string;
  description: string;
  archived: boolean;
  position: number;
  chapterCount: number;
  /** Active topics only (excludes completed / not-sitting papers). */
  counts: StatusCounts;
  mastery: number;
  /** Every topic, including completed papers (reference). */
  allCounts: StatusCounts;
  papers: PaperRef[];
  minutesThisWeek: number;
  nextExam: Exam | null;
}

export interface TopicLite {
  id: number;
  chapterId: number;
  title: string;
  status: TopicStatus;
  position: number;
  lastStudiedAt: string | null;
  hasNotes: boolean;
  resourceCount: number;
}

export interface ChapterWithTopics {
  id: number;
  courseId: number;
  paperId: number | null;
  /** False when the chapter's paper is completed / not sitting. */
  active: boolean;
  title: string;
  description: string;
  position: number;
  topics: TopicLite[];
  counts: StatusCounts;
  mastery: number;
}

export interface CourseDetail extends Omit<CourseSummary, "papers"> {
  papers: Paper[];
  chapters: ChapterWithTopics[];
  exams: Exam[];
}

export interface Resource {
  id: number;
  topicId: number;
  kind: ResourceKind;
  title: string;
  url: string;
  note: string;
  createdAt: string;
}

export interface StudySession {
  id: number;
  courseId: number;
  topicId: number | null;
  minutes: number;
  date: string;
  note: string;
  createdAt: string;
}

export interface TopicDetail extends TopicLite {
  notes: string;
  statusChangedAt: string | null;
  chapter: { id: number; title: string };
  course: CourseRef;
  paper: PaperRef | null;
  active: boolean;
  resources: Resource[];
  sessions: StudySession[];
  exams: { id: number; title: string; date: string; daysLeft: number }[];
  prevTopicId: number | null;
  nextTopicId: number | null;
}

export interface ActivityItem {
  id: number;
  kind: ActivityKind;
  createdAt: string;
  data: Record<string, unknown>;
  course: CourseRef | null;
  topic: { id: number; title: string } | null;
}

export interface AttentionItem {
  topic: TopicLite;
  chapterTitle: string;
  course: CourseRef;
  reason: string;
}

export interface Overview {
  today: string;
  courses: Record<Curriculum, CourseSummary[]>;
  totals: Record<Curriculum, Coverage>;
  upcomingExams: ExamWithCourse[];
  /** Last 14 days, oldest first. */
  days: { date: string; minutes: number }[];
  streak: number;
  minutesThisWeek: number;
  attention: AttentionItem[];
  recent: ActivityItem[];
}

export interface SessionWithRefs extends StudySession {
  course: CourseRef;
  topic: { id: number; title: string } | null;
}

export interface ApiError {
  error: string;
  issues?: { path: string; message: string }[];
}

// ---------------------------------------------------------------------------
// Phase 2
// ---------------------------------------------------------------------------

export interface DocumentInfo {
  id: number;
  course: CourseRef;
  chapter: { id: number; title: string } | null;
  topic: { id: number; title: string } | null;
  title: string;
  kind: DocumentKind;
  source: string;
  originalName: string;
  mime: string;
  size: number;
  pageCount: number;
  textStatus: TextStatus;
  textError: string;
  /** Pages that have text (embedded, typed, transcribed or read on this Mac). */
  pagesWithText: number;
  /** Pages whose text was recognised on this Mac (approximate for handwriting). */
  machineReadPages: number;
  /** Page numbers that couldn't be read reliably and should be checked or retyped. */
  pagesToCheck: number[];
  /** Whether on-device recognition is available on this computer. */
  ocrAvailable: boolean;
  /** Other courses whose tutor may also use this document (student-approved links). */
  alsoUsedIn: CourseRef[];
  notes: string;
  createdAt: string;
  /** URL that serves the original file (empty for typed text). */
  fileUrl: string;
}

export interface DocumentPage {
  page: number;
  text: string;
  origin: PageTextOrigin;
  /** On-device recognition confidence 0–1 (origin "ocr" only). */
  confidence: number | null;
  /** True when the page has no usable text or was machine-read unreliably. */
  needsCheck: boolean;
  /** Printed page number (e-books: the book's own label, e.g. "71" or "1001"); null when unknown. */
  label?: string | null;
  /** Book section, e.g. "Textbook · Chapter 2" (e-books). */
  section?: string | null;
}

export interface SearchResult {
  document: { id: number; title: string; kind: DocumentKind; course: CourseRef };
  page: number;
  snippet: string;
}

/** One excerpt offered to the tutor, labelled [S<n>] in the prompt. */
export interface RetrievedSource {
  n: number;
  documentId: number;
  title: string;
  page: number;
  pageCount: number;
  snippet: string;
  /** Text was machine-read from handwriting/scans: approximate, check the page. */
  machineRead?: boolean;
  /** E-book page whose maths was rebuilt from the layout and may be imprecise. */
  approxMath?: boolean;
  /** Page number printed in the book (e-books), when it differs from the reading-order position. */
  pageLabel?: string;
  /** Chapter / section of the page (e-books). */
  section?: string;
  /** Set when the document belongs to another course (a linked supporting source). */
  fromCourse?: { name: string; code: string; curriculum: Curriculum };
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  mode: TutorMode;
  attachments: { id: number; title: string; fileUrl: string }[];
  sources: RetrievedSource[];
  /** Source numbers the answer actually cited (validated against `sources`). */
  cited: number[];
  grounding: Grounding;
  provider: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  status: "complete" | "error";
  error: string;
  createdAt: string;
}

export interface ConversationSummary {
  id: number;
  course: CourseRef;
  chapter: { id: number; title: string } | null;
  topic: { id: number; title: string } | null;
  mode: TutorMode;
  title: string;
  useMaterials: boolean;
  /** Chosen catalog model id, or null = the default model. */
  model: string | null;
  messageCount: number;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
}

export interface Conversation extends ConversationSummary {
  messages: ChatMessage[];
  materialsCount: number;
  curriculum: Curriculum;
}

export interface ProviderInfo {
  id: string;
  label: string;
  local: boolean;
  /** Whether a key/runtime is configured — never the key itself. */
  available: boolean;
  reason?: string;
  dataFlow: string;
  consent: Partial<Record<AiConsentScope, boolean>> & { at?: string };
}

export interface ModelInfo extends CatalogModel {
  available: boolean;
  reason?: string;
}

export interface UsageLimits {
  maxOutputTokens: number;
  daily: { anthropic: number | null; openai: number | null };
  monthly: { anthropic: number | null; openai: number | null };
}

export interface ProviderUsage {
  provider: string;
  today: number;
  last7Days: number;
  month: number;
  allTime: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

/** "Continue with ChatGPT" state. Never contains tokens. */
export interface ChatGPTStatus {
  status: "disconnected" | "connecting" | "connected" | "reauth_required";
  /** True when ChatGPT plan usage ("token sharing") was granted. */
  sharing: boolean;
  account: { name?: string; email?: string } | null;
  error: { code: string; message: string } | null;
  /** Models discovered for this account (visibility "list", server order). */
  models: { slug: string; displayName: string }[];
  modelsCheckedAt: string | null;
  /** Set when the plan's usage limit was reached; ChatGPT requests are paused. */
  limit: { at: string; message: string } | null;
  usageUrl: string;
}

export interface AiStatus {
  providers: ProviderInfo[];
  models: ModelInfo[];
  /** Model used when a conversation has none chosen. */
  defaultModel: string;
  /** True only if the student chose a default (otherwise it's picked automatically). */
  defaultModelChosen: boolean;
  /** Per-token API billing (Anthropic/OpenAI keys). Off unless turned on. */
  paidApiEnabled: boolean;
  chatgpt: ChatGPTStatus | null;
  /** True when no provider is configured: StudyOS runs in local-only mode. */
  localOnly: boolean;
  limits: UsageLimits;
  usage: ProviderUsage[];
}

export interface ConsentRequired {
  error: string;
  consentRequired: { provider: string; label: string; scopes: AiConsentScope[]; dataFlow: string };
}

export interface Mistake {
  id: number;
  course: CourseRef;
  topic: { id: number; title: string } | null;
  conversationId: number | null;
  summary: string;
  detail: string;
  origin: "manual" | "tutor" | "solve";
  status: MistakeStatus;
  /** Consecutive unaided retest passes; two resolve the mistake. */
  streak: number;
  /** pass: correct on your own · fail: incorrect · assisted: correct with help. */
  lastResult: "pass" | "fail" | "assisted" | null;
  lastPassOn: string | null;
  /** Retest in progress (an unfinished Guided Solve attempt), if any. */
  activeRetest: { attemptId: number; conversationId: number | null } | null;
  occurrences: number;
  reviewCount: number;
  lastReviewedAt: string | null;
  nextReviewOn: string | null;
  due: boolean;
  createdAt: string;
}

/** Server-sent events from POST /api/conversations/:id/messages */
export type TutorStreamEvent =
  | { type: "start"; userMessage: ChatMessage; sources: RetrievedSource[]; provider: string; model: string }
  | { type: "delta"; text: string }
  | { type: "done"; message: ChatMessage; mistakes: Mistake[] }
  | { type: "error"; error: string };

// ---------------------------------------------------------------- Exam Tomorrow

export interface RevisionBlock {
  id: number;
  position: number;
  phase: RevisionPhase;
  unitKey: string | null;
  label: string;
  chapterId: number | null;
  topicId: number | null;
  minutes: number;
  status: BlockStatus;
  reason: string;
  guided: boolean;
  confidence: number | null;
  note: string;
  conversationId: number | null;
  completedAt: string | null;
}

export interface RevisionPlanSummary {
  id: number;
  course: CourseRef;
  examId: number | null;
  title: string;
  examDate: string;
  daysToExam: number;
  minutesAvailable: number;
  minutesLeft: number;
  status: "active" | "finished";
  blocksDone: number;
  blocksTotal: number;
  minutesDone: number;
  minutesPlanned: number;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionPlan extends RevisionPlanSummary {
  goals: string;
  chapters: { id: number; title: string }[];
  weakTopics: { id: number; title: string }[];
  weakNotes: string[];
  blocks: RevisionBlock[];
}

export interface RevisionStart {
  conversationId: number;
  /** Suggested first message (the student edits and sends it). */
  draft: string;
}


// ------------------------------------------------------- notes & flashcards

export interface RevisionNoteSummary {
  id: number;
  course: CourseRef;
  chapter: { id: number; title: string } | null;
  topic: { id: number; title: string } | null;
  title: string;
  origin: "ai" | "manual";
  edited: boolean;
  grounding: Grounding;
  cardCount: number;
  updatedAt: string;
  /** Notes mode (shared/notes NOTE_MODES) or "legacy". */
  mode: string;
}

export interface RevisionNote extends RevisionNoteSummary {
  content: string;
  sources: RetrievedSource[];
  cited: number[];
  provider: string;
  model: string;
  createdAt: string;
  /** Focus / exclusions it was generated with. */
  focus: string;
  /** Which of the student's materials covered each subsection (generated notes). */
  coverage: NoteCoverageItem[];
  /** Local quality checks; null for hand-written or legacy notes. */
  quality: NoteQuality | null;
}

/** What a chapter's notes would be built from, before any AI call. */
export interface NotePreview {
  chapter: string;
  exam: { title: string; date: string } | null;
  coverage: NoteCoverageItem[];
  sourceCount: number;
  byKind: { textbook: number; notebook: number; worksheet: number };
  chars: number;
  mistakes: number;
}

export interface Flashcard {
  id: number;
  course: CourseRef;
  topic: { id: number; title: string } | null;
  noteId: number | null;
  front: string;
  back: string;
  origin: "manual" | "notes" | "ai";
  intervalDays: number;
  ease: number;
  reps: number;
  lapses: number;
  due: string;
  isDue: boolean;
  suspended: boolean;
  lastReviewedAt: string | null;
  /** Days until the next exam for this course (caps intervals), if any. */
  daysToExam: number | null;
}

export interface FlashcardDeck {
  course: CourseRef;
  total: number;
  due: number;
  newCards: number;
  reviewedToday: number;
  nextExam: { title: string; date: string; daysToExam: number } | null;
}

export interface CardSuggestion {
  front: string;
  back: string;
}

// ------------------------------------------------------------ guided solving

export interface SolveAttempt {
  id: number;
  course: CourseRef;
  chapter: { id: number; title: string } | null;
  topic: { id: number; title: string } | null;
  conversationId: number | null;
  /** Set when this attempt is a retest of a mistake. */
  mistakeId: number | null;
  source: "own" | "generated";
  problem: string;
  highestHint: number;
  hints: number;
  checks: number;
  status: import("./solve").SolveStatus;
  outcome: import("./solve").SolveOutcome | null;
  note: string;
  /** Parts the tutor recorded hidden reference answers for (values hidden until the answer is checked). */
  expectedParts: string[];
  /** The student's submitted answers by part. */
  answers: Record<string, string>;
  /** Per-part checks (after submitting). */
  verification: AnswerCheck[];
  verdict: "correct" | "incorrect" | "review" | null;
  evidence: "verified" | "reviewed" | null;
  /** Reference answers, shown only once the answer has been checked. */
  references: { part: string; value: string; source: "tutor" | "student"; checked: boolean }[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface SolveStart {
  attempt: SolveAttempt;
  conversationId: number;
  /** Suggested first message (not sent). */
  draft: string;
}

export interface RetestStart {
  attemptId: number;
  conversationId: number;
  /** Suggested first message (not sent). */
  draft: string;
}

export interface AnswerCheck {
  part: string;
  verdict: "correct" | "incorrect" | "review";
  reasons: string[];
  referenceChecked: boolean;
}

export interface SolveFinish extends SolveAttempt {
  /** Result when this attempt was a mistake retest (null while under review or not a retest). */
  retest: { result: "pass" | "fail" | "assisted"; resolved: boolean; sameDay: boolean; nextReviewOn: string } | null;
  /** Notebook entry created or updated because the solve wasn't unaided. */
  loggedMistakeId: number | null;
}

/** GET /topics/find — command palette results. */
export interface TopicHit {
  id: number;
  title: string;
  status: TopicStatus;
  chapterTitle: string;
  courseId: number;
  courseName: string;
  courseCode: string;
  color: CourseColor;
  curriculum: Curriculum;
}
