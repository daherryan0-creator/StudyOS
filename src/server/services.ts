/**
 * Read-side query builders. Data volumes are tiny (one student), so we favour
 * a few simple queries plus in-memory aggregation over clever SQL.
 */
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type {
  ActivityItem,
  AttentionItem,
  ChapterWithTopics,
  CourseDetail,
  CourseRef,
  CourseSummary,
  Coverage,
  Exam,
  ExamWithCourse,
  Overview,
  TopicDetail,
  TopicLite,
} from "../shared/api";
import {
  addDays,
  countStatuses,
  daysBetween,
  emptyCounts,
  masteryOf,
  totalTopics,
  TOPIC_STATUSES,
  type ActivityKind,
  type Curriculum,
  type TopicStatus,
} from "../shared/domain";
import type { DB } from "./db/client";
import {
  activity,
  chapters,
  courses,
  examTopics,
  exams,
  resources,
  studySessions,
  topics,
} from "./db/schema";

type CourseRow = typeof courses.$inferSelect;
type ExamRow = typeof exams.$inferSelect;
type TopicRow = typeof topics.$inferSelect;

export function courseRef(c: CourseRow): CourseRef {
  return { id: c.id, name: c.name, code: c.code, curriculum: c.curriculum, color: c.color };
}

function coverageOf(statuses: TopicStatus[]): Coverage {
  const counts = countStatuses(statuses);
  return { total: totalTopics(counts), counts, mastery: masteryOf(counts) };
}

export function logActivity(
  db: DB,
  kind: ActivityKind,
  refs: { courseId?: number | null; topicId?: number | null; data?: Record<string, unknown> } = {},
) {
  db.insert(activity)
    .values({
      kind,
      courseId: refs.courseId ?? null,
      topicId: refs.topicId ?? null,
      data: JSON.stringify(refs.data ?? {}),
    })
    .run();
}

/** Attach coverage + daysLeft to raw exam rows. */
export function buildExams(db: DB, rows: ExamRow[], today: string): Exam[] {
  if (rows.length === 0) return [];
  const links = db
    .select({ examId: examTopics.examId, topicId: examTopics.topicId, status: topics.status })
    .from(examTopics)
    .innerJoin(topics, eq(topics.id, examTopics.topicId))
    .where(
      inArray(
        examTopics.examId,
        rows.map((r) => r.id),
      ),
    )
    .all();
  const byExam = new Map<number, { ids: number[]; statuses: TopicStatus[] }>();
  for (const l of links) {
    const e = byExam.get(l.examId) ?? { ids: [], statuses: [] };
    e.ids.push(l.topicId);
    e.statuses.push(l.status);
    byExam.set(l.examId, e);
  }
  return rows.map((r) => {
    const l = byExam.get(r.id) ?? { ids: [], statuses: [] };
    return {
      id: r.id,
      courseId: r.courseId,
      title: r.title,
      kind: r.kind,
      date: r.date,
      paper: r.paper,
      notes: r.notes,
      daysLeft: daysBetween(today, r.date),
      topicIds: l.ids,
      coverage: coverageOf(l.statuses),
    };
  });
}

function topicLite(t: TopicRow, resourceCount: number): TopicLite {
  return {
    id: t.id,
    chapterId: t.chapterId,
    title: t.title,
    status: t.status,
    position: t.position,
    lastStudiedAt: t.lastStudiedAt,
    hasNotes: t.notes.trim().length > 0,
    resourceCount,
  };
}

function resourceCounts(db: DB, topicIds: number[]): Map<number, number> {
  const m = new Map<number, number>();
  if (topicIds.length === 0) return m;
  const rows = db
    .select({ topicId: resources.topicId, n: sql<number>`count(*)` })
    .from(resources)
    .where(inArray(resources.topicId, topicIds))
    .groupBy(resources.topicId)
    .all();
  for (const r of rows) m.set(r.topicId, r.n);
  return m;
}

export function listCourseSummaries(
  db: DB,
  today: string,
  opts: { includeArchived?: boolean } = {},
): CourseSummary[] {
  const rows = db
    .select()
    .from(courses)
    .where(opts.includeArchived ? undefined : eq(courses.archived, false))
    .orderBy(asc(courses.position), asc(courses.id))
    .all();
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const statusRows = db
    .select({ courseId: chapters.courseId, status: topics.status, n: sql<number>`count(*)` })
    .from(topics)
    .innerJoin(chapters, eq(chapters.id, topics.chapterId))
    .where(inArray(chapters.courseId, ids))
    .groupBy(chapters.courseId, topics.status)
    .all();
  const chapterRows = db
    .select({ courseId: chapters.courseId, n: sql<number>`count(*)` })
    .from(chapters)
    .where(inArray(chapters.courseId, ids))
    .groupBy(chapters.courseId)
    .all();
  const weekStart = addDays(today, -6);
  const minuteRows = db
    .select({ courseId: studySessions.courseId, m: sql<number>`sum(${studySessions.minutes})` })
    .from(studySessions)
    .where(and(inArray(studySessions.courseId, ids), gte(studySessions.date, weekStart)))
    .groupBy(studySessions.courseId)
    .all();
  const upcoming = buildExams(
    db,
    db
      .select()
      .from(exams)
      .where(and(inArray(exams.courseId, ids), gte(exams.date, today)))
      .orderBy(asc(exams.date))
      .all(),
    today,
  );

  return rows.map((c) => {
    const counts = emptyCounts();
    for (const s of statusRows) if (s.courseId === c.id) counts[s.status] = s.n;
    return {
      ...courseRef(c),
      level: c.level,
      description: c.description,
      archived: c.archived,
      position: c.position,
      chapterCount: chapterRows.find((r) => r.courseId === c.id)?.n ?? 0,
      counts,
      mastery: masteryOf(counts),
      minutesThisWeek: minuteRows.find((r) => r.courseId === c.id)?.m ?? 0,
      nextExam: upcoming.find((e) => e.courseId === c.id) ?? null,
    };
  });
}

export function getCourseDetail(db: DB, id: number, today: string): CourseDetail | null {
  const summary = listCourseSummaries(db, today, { includeArchived: true }).find((c) => c.id === id);
  if (!summary) return null;
  const chapterRows = db
    .select()
    .from(chapters)
    .where(eq(chapters.courseId, id))
    .orderBy(asc(chapters.position), asc(chapters.id))
    .all();
  const topicRows = chapterRows.length
    ? db
        .select()
        .from(topics)
        .where(
          inArray(
            topics.chapterId,
            chapterRows.map((c) => c.id),
          ),
        )
        .orderBy(asc(topics.position), asc(topics.id))
        .all()
    : [];
  const rc = resourceCounts(
    db,
    topicRows.map((t) => t.id),
  );
  const chaptersOut: ChapterWithTopics[] = chapterRows.map((ch) => {
    const ts = topicRows
      .filter((t) => t.chapterId === ch.id)
      .map((t) => topicLite(t, rc.get(t.id) ?? 0));
    const counts = countStatuses(ts.map((t) => t.status));
    return {
      id: ch.id,
      courseId: ch.courseId,
      title: ch.title,
      description: ch.description,
      position: ch.position,
      topics: ts,
      counts,
      mastery: masteryOf(counts),
    };
  });
  const examRows = db
    .select()
    .from(exams)
    .where(eq(exams.courseId, id))
    .orderBy(asc(exams.date))
    .all();
  return { ...summary, chapters: chaptersOut, exams: buildExams(db, examRows, today) };
}

export function getTopicDetail(db: DB, id: number, today: string): TopicDetail | null {
  const row = db
    .select({ topic: topics, chapter: chapters, course: courses })
    .from(topics)
    .innerJoin(chapters, eq(chapters.id, topics.chapterId))
    .innerJoin(courses, eq(courses.id, chapters.courseId))
    .where(eq(topics.id, id))
    .get();
  if (!row) return null;
  const { topic, chapter, course } = row;

  // Flattened order of every topic in the course, for prev/next navigation.
  const ordered = db
    .select({ id: topics.id })
    .from(topics)
    .innerJoin(chapters, eq(chapters.id, topics.chapterId))
    .where(eq(chapters.courseId, course.id))
    .orderBy(asc(chapters.position), asc(chapters.id), asc(topics.position), asc(topics.id))
    .all();
  const idx = ordered.findIndex((t) => t.id === id);

  const res = db
    .select()
    .from(resources)
    .where(eq(resources.topicId, id))
    .orderBy(asc(resources.id))
    .all();
  const sessions = db
    .select()
    .from(studySessions)
    .where(eq(studySessions.topicId, id))
    .orderBy(desc(studySessions.date), desc(studySessions.id))
    .limit(20)
    .all();
  const examRows = db
    .select({ id: exams.id, title: exams.title, date: exams.date })
    .from(examTopics)
    .innerJoin(exams, eq(exams.id, examTopics.examId))
    .where(eq(examTopics.topicId, id))
    .orderBy(asc(exams.date))
    .all();

  return {
    ...topicLite(topic, res.length),
    notes: topic.notes,
    statusChangedAt: topic.statusChangedAt,
    chapter: { id: chapter.id, title: chapter.title },
    course: courseRef(course),
    resources: res,
    sessions,
    exams: examRows.map((e) => ({ ...e, daysLeft: daysBetween(today, e.date) })),
    prevTopicId: idx > 0 ? ordered[idx - 1]!.id : null,
    nextTopicId: idx >= 0 && idx < ordered.length - 1 ? ordered[idx + 1]!.id : null,
  };
}

export function listExams(db: DB, today: string): ExamWithCourse[] {
  const rows = db
    .select({ exam: exams, course: courses })
    .from(exams)
    .innerJoin(courses, eq(courses.id, exams.courseId))
    .orderBy(asc(exams.date), asc(exams.id))
    .all();
  const built = buildExams(
    db,
    rows.map((r) => r.exam),
    today,
  );
  return built.map((e, i) => ({ ...e, course: courseRef(rows[i]!.course) }));
}

export function studyDays(db: DB, today: string, n: number) {
  const start = addDays(today, -(n - 1));
  const rows = db
    .select({ date: studySessions.date, m: sql<number>`sum(${studySessions.minutes})` })
    .from(studySessions)
    .where(and(gte(studySessions.date, start), lte(studySessions.date, today)))
    .groupBy(studySessions.date)
    .all();
  const byDate = new Map(rows.map((r) => [r.date, r.m]));
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(start, i);
    return { date, minutes: byDate.get(date) ?? 0 };
  });
}

/** Consecutive days with study, ending today (or yesterday if today is still empty). */
export function computeStreak(db: DB, today: string): number {
  const dates = new Set(
    db
      .selectDistinct({ date: studySessions.date })
      .from(studySessions)
      .where(gte(studySessions.date, addDays(today, -400)))
      .all()
      .map((r) => r.date),
  );
  let cursor = dates.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (dates.has(cursor)) {
    streak++;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

function topicWithContext(db: DB) {
  return db
    .select({ topic: topics, chapterTitle: chapters.title, course: courses })
    .from(topics)
    .innerJoin(chapters, eq(chapters.id, topics.chapterId))
    .innerJoin(courses, eq(courses.id, chapters.courseId));
}

export function attentionItems(db: DB, today: string, limit = 6): AttentionItem[] {
  const out: AttentionItem[] = [];
  const seen = new Set<number>();

  // 1. Weak topics that appear on an exam in the next 21 days.
  const soon = db
    .select({ topicId: examTopics.topicId, title: exams.title, date: exams.date })
    .from(examTopics)
    .innerJoin(exams, eq(exams.id, examTopics.examId))
    .where(and(gte(exams.date, today), lte(exams.date, addDays(today, 21))))
    .orderBy(asc(exams.date))
    .all();
  if (soon.length) {
    const rows = topicWithContext(db)
      .where(
        and(
          inArray(
            topics.id,
            soon.map((s) => s.topicId),
          ),
          inArray(topics.status, ["not_started", "learning"]),
          eq(courses.archived, false),
        ),
      )
      .all();
    for (const s of soon) {
      const r = rows.find((x) => x.topic.id === s.topicId);
      if (!r || seen.has(r.topic.id)) continue;
      seen.add(r.topic.id);
      const d = daysBetween(today, s.date);
      out.push({
        topic: topicLite(r.topic, 0),
        chapterTitle: r.chapterTitle,
        course: courseRef(r.course),
        reason: `${s.title} ${d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`}`,
      });
      if (out.length >= limit) return out;
    }
  }

  // 2. Topics in progress that haven't been touched in 10+ days.
  const cutoff = addDays(today, -10);
  const lastTouched = sql`coalesce(${topics.lastStudiedAt}, ${topics.statusChangedAt}, ${topics.createdAt})`;
  const stale = topicWithContext(db)
    .where(
      and(
        inArray(topics.status, ["learning", "reviewing"]),
        eq(courses.archived, false),
        sql`substr(${lastTouched}, 1, 10) <= ${cutoff}`,
      ),
    )
    .orderBy(lastTouched)
    .limit(limit)
    .all();
  for (const r of stale) {
    if (seen.has(r.topic.id)) continue;
    seen.add(r.topic.id);
    const last = (r.topic.lastStudiedAt ?? r.topic.statusChangedAt ?? r.topic.createdAt).slice(0, 10);
    out.push({
      topic: topicLite(r.topic, 0),
      chapterTitle: r.chapterTitle,
      course: courseRef(r.course),
      reason: `Not revisited in ${daysBetween(last, today)} days`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function recentActivity(db: DB, limit = 12): ActivityItem[] {
  const rows = db
    .select({ a: activity, course: courses, topicTitle: topics.title })
    .from(activity)
    .leftJoin(courses, eq(courses.id, activity.courseId))
    .leftJoin(topics, eq(topics.id, activity.topicId))
    .orderBy(desc(activity.createdAt), desc(activity.id))
    .limit(limit)
    .all();
  return rows.map((r) => {
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(r.a.data) as Record<string, unknown>;
    } catch {
      /* a malformed payload just renders without details */
    }
    return {
      id: r.a.id,
      kind: r.a.kind,
      createdAt: r.a.createdAt,
      data,
      course: r.course ? courseRef(r.course) : null,
      topic: r.a.topicId && r.topicTitle ? { id: r.a.topicId, title: r.topicTitle } : null,
    };
  });
}

export function getOverview(db: DB, today: string): Overview {
  const all = listCourseSummaries(db, today);
  const byCurr: Record<Curriculum, CourseSummary[]> = { sabis: [], cambridge: [] };
  for (const c of all) byCurr[c.curriculum].push(c);
  const totals = {} as Overview["totals"];
  for (const k of ["sabis", "cambridge"] as const) {
    const counts = emptyCounts();
    for (const c of byCurr[k]) for (const s of TOPIC_STATUSES) counts[s] += c.counts[s];
    totals[k] = { total: totalTopics(counts), counts, mastery: masteryOf(counts) };
  }
  const days = studyDays(db, today, 14);
  const activeIds = new Set(all.map((c) => c.id));
  return {
    today,
    courses: byCurr,
    totals,
    upcomingExams: listExams(db, today)
      .filter((e) => e.daysLeft >= 0 && activeIds.has(e.courseId))
      .slice(0, 6),
    days,
    streak: computeStreak(db, today),
    minutesThisWeek: days.slice(-7).reduce((s, d) => s + d.minutes, 0),
    attention: attentionItems(db, today),
    recent: recentActivity(db),
  };
}
