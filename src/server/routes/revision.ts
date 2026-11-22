/**
 * Exam Tomorrow: create a revision plan for one exam, run it block by block
 * (each block opens a focused tutor conversation), and adapt it from the student's
 * confidence ratings and the time they have left. Progress is saved per block,
 * completed blocks are logged as study sessions, and topic statuses only move up.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { RevisionBlock, RevisionPlan, RevisionPlanSummary, RevisionStart } from "../../shared/api";
import { blockCompleteSchema, daysBetween, revisionPlanCreateSchema, timeLeftSchema, type TopicStatus } from "../../shared/domain";
import {
  REVISION_PHASE_LABEL,
  applyFeedback,
  buildSchedule,
  fitToTime,
  unitWeight,
  type PlannedBlock,
  type RevisionUnit,
} from "../../shared/revision";
import type { DB } from "../db/client";
import {
  chapters,
  conversations,
  courses,
  examTopics,
  exams,
  mistakes,
  revisionBlocks,
  revisionPlans,
  studySessions,
  topics,
} from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import { courseRef, logActivity } from "../services";

type BlockRow = typeof revisionBlocks.$inferSelect;
type PlanRow = typeof revisionPlans.$inferSelect;
type Planned = PlannedBlock & { id?: number };

const parseIds = (s: string) => (JSON.parse(s) as unknown[]).filter((x): x is number => typeof x === "number");
const parseStrings = (s: string) => (JSON.parse(s) as unknown[]).filter((x): x is string => typeof x === "string");

function blockOut(b: BlockRow): RevisionBlock {
  return {
    id: b.id,
    position: b.position,
    phase: b.phase,
    unitKey: b.unitKey,
    label: b.label,
    chapterId: b.chapterId,
    topicId: b.topicId,
    minutes: b.minutes,
    status: b.status,
    reason: b.reason,
    guided: b.guided,
    confidence: b.confidence,
    note: b.note,
    conversationId: b.conversationId,
    completedAt: b.completedAt,
  };
}

function planBlocks(db: DB, planId: number) {
  return db.select().from(revisionBlocks).where(eq(revisionBlocks.planId, planId)).orderBy(asc(revisionBlocks.position)).all();
}

function summary(db: DB, p: PlanRow, today: string): RevisionPlanSummary {
  const course = db.select().from(courses).where(eq(courses.id, p.courseId)).get()!;
  const blocks = planBlocks(db, p.id);
  const live = blocks.filter((b) => b.status !== "skipped");
  return {
    id: p.id,
    course: courseRef(course),
    examId: p.examId,
    title: p.title,
    examDate: p.examDate,
    daysToExam: daysBetween(today, p.examDate),
    minutesAvailable: p.minutesAvailable,
    minutesLeft: p.minutesLeft,
    status: p.status,
    blocksDone: live.filter((b) => b.status === "done").length,
    blocksTotal: live.length,
    minutesDone: live.filter((b) => b.status === "done").reduce((n, b) => n + b.minutes, 0),
    minutesPlanned: live.reduce((n, b) => n + b.minutes, 0),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function detail(db: DB, id: number, today: string): RevisionPlan | null {
  const p = db.select().from(revisionPlans).where(eq(revisionPlans.id, id)).get();
  if (!p) return null;
  const chIds = parseIds(p.chapterIds);
  const tIds = parseIds(p.weakTopicIds);
  return {
    ...summary(db, p, today),
    goals: p.goals,
    chapters: chIds.length
      ? db
          .select({ id: chapters.id, title: chapters.title })
          .from(chapters)
          .where(inArray(chapters.id, chIds))
          .orderBy(asc(chapters.position))
          .all()
      : [],
    weakTopics: tIds.length ? db.select({ id: topics.id, title: topics.title }).from(topics).where(inArray(topics.id, tIds)).all() : [],
    weakNotes: parseStrings(p.weakNotes),
    blocks: planBlocks(db, p.id).map(blockOut),
  };
}

/** Replace a plan's blocks with a new schedule, keeping ids (and their links) of existing blocks. */
function saveBlocks(db: DB, planId: number, blocks: Planned[]) {
  const seen = new Set<number>();
  db.transaction((tx) => {
    const keep: number[] = [];
    blocks.forEach((b, position) => {
      const values = {
        planId,
        position,
        phase: b.phase,
        unitKey: b.unitKey,
        label: b.label,
        chapterId: b.chapterId,
        topicId: b.topicId,
        minutes: b.minutes,
        status: b.status,
        reason: b.reason,
        guided: b.guided,
        confidence: b.confidence,
      };
      if (b.id && !seen.has(b.id)) {
        seen.add(b.id);
        keep.push(b.id);
        tx.update(revisionBlocks).set(values).where(eq(revisionBlocks.id, b.id)).run();
      } else {
        // Added by adaptation: a copy of a block must not reuse its id or conversation.
        const [row] = tx.insert(revisionBlocks).values(values).returning({ id: revisionBlocks.id }).all();
        keep.push(row!.id);
      }
    });
    const all = tx.select({ id: revisionBlocks.id }).from(revisionBlocks).where(eq(revisionBlocks.planId, planId)).all();
    const stale = all.map((r) => r.id).filter((id) => !keep.includes(id));
    if (stale.length) tx.delete(revisionBlocks).where(inArray(revisionBlocks.id, stale)).run();
  });
}

const asPlanned = (rows: BlockRow[]): Planned[] =>
  rows.map((b) => ({
    id: b.id,
    phase: b.phase,
    unitKey: b.unitKey,
    label: b.label,
    chapterId: b.chapterId,
    topicId: b.topicId,
    minutes: b.minutes,
    status: b.status,
    reason: b.reason,
    guided: b.guided,
    confidence: b.confidence,
  }));

/** First message suggested when a block starts (the student edits it, then sends it). */
export function blockDraft(b: BlockRow, plan: PlanRow, curriculum: string): string {
  const what = b.label || "everything covered for this exam";
  const exam = `my ${plan.title} on ${plan.examDate}`;
  const style = curriculum === "cambridge" ? "Cambridge exam-style" : "SABIS exam-style";
  switch (b.phase) {
    case "understand":
      return `I'm revising for ${exam}. Help me really understand ${what} in about ${b.minutes} minutes: start from what I already know, build it up step by step with one worked example, and check my understanding with quick questions before moving on.`;
    case "practice":
      return b.guided
        ? `Give me one ${style} question on ${what}. I want to solve it myself: give me the smallest hint only when I ask, and don't show the full solution unless I ask.`
        : `Give me ${style} questions on ${what}, one at a time. Let me solve each on my own, then check my answer and point out any mistakes.`;
    case "mistakes":
      return `Let's go through my open mistakes for this course before ${exam}. Quiz me on each one so I can show I've fixed it.`;
    case "final_review":
      return `Final review for ${exam}: give me a mixed set of short ${style} questions across everything covered, one at a time, and tell me what to look at again tonight.`;
  }
}

const STATUS_RANK: Record<TopicStatus, number> = { not_started: 0, learning: 1, reviewing: 2, confident: 3 };

export function registerRevisionRoutes(app: Hono, ctx: RouteContext) {
  const { db, now, today } = ctx;

  app.get("/revision/plans", (c) =>
    c.json(
      db
        .select()
        .from(revisionPlans)
        .orderBy(desc(revisionPlans.updatedAt), desc(revisionPlans.id))
        .all()
        .map((p) => summary(db, p, today())),
    ),
  );

  app.get("/revision/plans/:id", (c) => {
    const d = detail(db, idParam(c.req.param("id")), today());
    return d ? c.json(d) : notFound("Plan");
  });

  app.post("/revision/plans", async (c) => {
    const input = await body(c.req, revisionPlanCreateSchema);
    const course = db.select().from(courses).where(eq(courses.id, input.courseId)).get();
    if (!course) notFound("Course");

    // Chapters and weak topics must belong to this course.
    const chs = input.chapterIds.length
      ? db
          .select()
          .from(chapters)
          .where(and(eq(chapters.courseId, course.id), inArray(chapters.id, input.chapterIds)))
          .orderBy(asc(chapters.position))
          .all()
      : [];
    if (chs.length !== new Set(input.chapterIds).size) throw new HTTPException(400, { message: "A chapter doesn't belong to that course" });
    const weakTopics = input.weakTopicIds.length
      ? db
          .select({ id: topics.id, title: topics.title, status: topics.status, chapterId: topics.chapterId })
          .from(topics)
          .innerJoin(chapters, eq(chapters.id, topics.chapterId))
          .where(and(eq(chapters.courseId, course.id), inArray(topics.id, input.weakTopicIds)))
          .all()
      : [];
    if (weakTopics.length !== new Set(input.weakTopicIds).size)
      throw new HTTPException(400, { message: "A topic doesn't belong to that course" });

    // The exam: an existing one in this course, or a new one linked to the covered topics.
    let examId: number;
    let title: string;
    let examDate: string;
    if (input.examId) {
      const e = db.select().from(exams).where(eq(exams.id, input.examId)).get();
      if (!e || e.courseId !== course.id) throw new HTTPException(400, { message: "That exam isn't in this course" });
      examId = e.id;
      title = e.title;
      examDate = e.date;
    } else {
      const ne = input.newExam!;
      const [row] = db
        .insert(exams)
        .values({ courseId: course.id, paperId: ne.paperId ?? null, title: ne.title, kind: "test", date: ne.date })
        .returning()
        .all();
      examId = row!.id;
      title = row!.title;
      examDate = row!.date;
      const covered = chs.length
        ? db.select({ id: topics.id }).from(topics).where(inArray(topics.chapterId, chs.map((ch) => ch.id))).all()
        : [];
      for (const topicId of new Set([...covered.map((t) => t.id), ...weakTopics.map((t) => t.id)]))
        db.insert(examTopics).values({ examId, topicId }).run();
      logActivity(db, "exam_created", { courseId: course.id, data: { title, date: examDate } });
    }

    // Units: covered chapters, plus weak topics and typed weak spots as focused units.
    const open = db
      .select({ topicId: mistakes.topicId })
      .from(mistakes)
      .where(and(eq(mistakes.courseId, course.id), eq(mistakes.status, "open")))
      .all();
    const openByTopic = new Map<number | null, number>();
    for (const m of open) openByTopic.set(m.topicId, (openByTopic.get(m.topicId) ?? 0) + 1);
    const units: RevisionUnit[] = [];
    for (const ch of chs) {
      const ts = db.select({ id: topics.id, status: topics.status }).from(topics).where(eq(topics.chapterId, ch.id)).all();
      units.push({
        key: `chapter:${ch.id}`,
        label: ch.title,
        chapterId: ch.id,
        topicId: null,
        weak: false,
        weight: unitWeight({
          weak: false,
          statuses: ts.map((t) => t.status),
          openMistakes: ts.reduce((n, t) => n + (openByTopic.get(t.id) ?? 0), 0),
        }),
      });
    }
    for (const t of weakTopics)
      units.push({
        key: `topic:${t.id}`,
        label: t.title,
        chapterId: t.chapterId,
        topicId: t.id,
        weak: true,
        weight: unitWeight({ weak: true, statuses: [t.status], openMistakes: openByTopic.get(t.id) ?? 0 }),
      });
    for (const note of input.weakNotes)
      units.push({
        key: `weak:${note.toLowerCase()}`,
        label: note,
        chapterId: null,
        topicId: null,
        weak: true,
        weight: unitWeight({ weak: true, statuses: [], openMistakes: 0 }),
      });

    const minutes = Math.round(input.hours * 60);
    const stamp = now().toISOString();
    const [plan] = db
      .insert(revisionPlans)
      .values({
        courseId: course.id,
        examId,
        title,
        examDate,
        minutesAvailable: minutes,
        minutesLeft: minutes,
        chapterIds: JSON.stringify(chs.map((ch) => ch.id)),
        weakTopicIds: JSON.stringify(weakTopics.map((t) => t.id)),
        weakNotes: JSON.stringify(input.weakNotes),
        goals: input.goals,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning()
      .all();
    saveBlocks(db, plan!.id, buildSchedule(units, minutes, open.length));
    return c.json(detail(db, plan!.id, today()), 201);
  });

  /** Tell StudyOS how much time is really left; the remaining blocks are re-fitted. */
  app.put("/revision/plans/:id/time", async (c) => {
    const id = idParam(c.req.param("id"));
    const plan = db.select().from(revisionPlans).where(eq(revisionPlans.id, id)).get();
    if (!plan) notFound("Plan");
    const { hoursLeft } = await body(c.req, timeLeftSchema);
    const minutesLeft = Math.round(hoursLeft * 60);
    saveBlocks(db, id, fitToTime(asPlanned(planBlocks(db, id)), minutesLeft));
    db.update(revisionPlans).set({ minutesLeft, updatedAt: now().toISOString() }).where(eq(revisionPlans.id, id)).run();
    return c.json(detail(db, id, today()));
  });

  app.delete("/revision/plans/:id", (c) => {
    const res = db.delete(revisionPlans).where(eq(revisionPlans.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Plan");
    return c.body(null, 204);
  });

  /** Open (or reopen) the tutor conversation for a block. Nothing is sent to an AI here. */
  app.post("/revision/blocks/:id/start", (c) => {
    const id = idParam(c.req.param("id"));
    const b = db.select().from(revisionBlocks).where(eq(revisionBlocks.id, id)).get();
    if (!b) notFound("Block");
    const plan = db.select().from(revisionPlans).where(eq(revisionPlans.id, b.planId)).get()!;
    const course = db.select().from(courses).where(eq(courses.id, plan.courseId)).get()!;
    let conversationId = b.conversationId;
    if (!conversationId || !db.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).get()) {
      const mode = b.phase === "understand" ? "explain" : b.phase === "mistakes" ? "review" : b.guided ? "guided" : "practice";
      const stamp = now().toISOString();
      const [row] = db
        .insert(conversations)
        .values({
          courseId: plan.courseId,
          chapterId: b.chapterId,
          topicId: b.topicId,
          mode,
          title: `Exam Tomorrow · ${REVISION_PHASE_LABEL[b.phase]}${b.label ? `: ${b.label}` : ""}`.slice(0, 120),
          useMaterials: true,
          createdAt: stamp,
          updatedAt: stamp,
        })
        .returning({ id: conversations.id })
        .all();
      conversationId = row!.id;
      db.update(revisionBlocks).set({ conversationId }).where(eq(revisionBlocks.id, id)).run();
    }
    return c.json({ conversationId, draft: blockDraft(b, plan, course.curriculum) } satisfies RevisionStart);
  });

  /** Finish a block with a confidence rating; the rest of the plan adapts. */
  app.post("/revision/blocks/:id/complete", async (c) => {
    const id = idParam(c.req.param("id"));
    const b = db.select().from(revisionBlocks).where(eq(revisionBlocks.id, id)).get();
    if (!b) notFound("Block");
    if (b.status === "done") throw new HTTPException(409, { message: "This block is already done" });
    const input = await body(c.req, blockCompleteSchema);
    const plan = db.select().from(revisionPlans).where(eq(revisionPlans.id, b.planId)).get()!;
    const spent = input.minutesSpent ?? b.minutes;
    const minutesLeft = Math.max(0, plan.minutesLeft - spent);
    const rows = planBlocks(db, plan.id);
    const index = rows.findIndex((r) => r.id === id);
    const next = applyFeedback(asPlanned(rows), index, input.confidence, minutesLeft);
    next[index] = { ...next[index]!, minutes: spent };
    saveBlocks(db, plan.id, next);
    const stamp = now().toISOString();
    db.update(revisionBlocks).set({ note: input.note, completedAt: stamp }).where(eq(revisionBlocks.id, id)).run();

    // Save progress: a study session, and the topic's status moves up (never down).
    db.insert(studySessions)
      .values({
        courseId: plan.courseId,
        topicId: b.topicId,
        minutes: spent,
        date: today(),
        note: `Exam Tomorrow · ${REVISION_PHASE_LABEL[b.phase]}${b.label ? `: ${b.label}` : ""} (confidence ${input.confidence}/5)`,
      })
      .run();
    if (b.topicId) {
      const t = db.select().from(topics).where(eq(topics.id, b.topicId)).get();
      if (t) {
        // Self-rated confidence isn't evidence of mastery: a block only marks the topic as being learnt.
        // "reviewing"/"confident" come from checked, independent work (Guided Solve, retests).
        const target: TopicStatus = "learning";
        const set: Partial<typeof topics.$inferInsert> = { lastStudiedAt: stamp };
        if (STATUS_RANK[target] > STATUS_RANK[t.status]) Object.assign(set, { status: target, statusChangedAt: stamp });
        db.update(topics).set(set).where(eq(topics.id, t.id)).run();
      }
    }
    logActivity(db, "session_logged", { courseId: plan.courseId, topicId: b.topicId, data: { minutes: spent, source: "exam_tomorrow" } });

    const remaining = db
      .select({ n: sql<number>`count(*)` })
      .from(revisionBlocks)
      .where(and(eq(revisionBlocks.planId, plan.id), eq(revisionBlocks.status, "todo")))
      .get()!.n;
    db.update(revisionPlans)
      .set({ minutesLeft, updatedAt: stamp, status: Number(remaining) === 0 ? "finished" : "active" })
      .where(eq(revisionPlans.id, plan.id))
      .run();
    return c.json(detail(db, plan.id, today()));
  });

  app.post("/revision/blocks/:id/skip", (c) => {
    const id = idParam(c.req.param("id"));
    const b = db.select().from(revisionBlocks).where(eq(revisionBlocks.id, id)).get();
    if (!b) notFound("Block");
    const plan = db.select().from(revisionPlans).where(eq(revisionPlans.id, b.planId)).get()!;
    const rows = asPlanned(planBlocks(db, plan.id)).map((r) =>
      r.id === id ? { ...r, status: "skipped" as const, reason: "You skipped this." } : r,
    );
    const next = fitToTime(rows, plan.minutesLeft);
    saveBlocks(db, plan.id, next);
    db.update(revisionPlans)
      .set({ updatedAt: now().toISOString(), status: next.some((r) => r.status === "todo") ? "active" : "finished" })
      .where(eq(revisionPlans.id, plan.id))
      .run();
    return c.json(detail(db, plan.id, today()));
  });
}
