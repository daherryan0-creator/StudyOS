/** Response shapes returned by the StudyOS JSON API (`/api/*`). */
import type {
  ActivityKind,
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
