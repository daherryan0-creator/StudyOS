/** Mistake notebook with simple spaced review. */
import { and, asc, desc, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Mistake, RetestStart } from "../../shared/api";
import { retestDraft } from "../../shared/retest";
import { mistakeCreateSchema, mistakeUpdateSchema, nextReviewDate } from "../../shared/domain";
import type { DB } from "../db/client";
import { chapters, conversations, courses, mistakes, solveAttempts, topics } from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import { courseRef, logActivity } from "../services";

export function mistakeRows(db: DB, today: string, where?: SQL): Mistake[] {
  // Retests in progress (unfinished Guided Solve attempts aimed at a mistake).
  const active = new Map(
    db
      .select({ mistakeId: solveAttempts.mistakeId, id: solveAttempts.id, conversationId: solveAttempts.conversationId })
      .from(solveAttempts)
      .where(and(eq(solveAttempts.status, "active"), isNotNull(solveAttempts.mistakeId)))
      .all()
      .map((a) => [a.mistakeId!, { attemptId: a.id, conversationId: a.conversationId }]),
  );
  return db
    .select({ m: mistakes, course: courses, topicTitle: topics.title })
    .from(mistakes)
    .innerJoin(courses, eq(courses.id, mistakes.courseId))
    .leftJoin(topics, eq(topics.id, mistakes.topicId))
    .where(where)
    .orderBy(asc(mistakes.status), sql`coalesce(${mistakes.nextReviewOn}, '9999')`, desc(mistakes.occurrences), desc(mistakes.id))
    .all()
    .map(({ m, course, topicTitle }) => ({
      id: m.id,
      course: courseRef(course),
      topic: m.topicId && topicTitle ? { id: m.topicId, title: topicTitle } : null,
      conversationId: m.conversationId,
      summary: m.summary,
      detail: m.detail,
      origin: m.origin,
      status: m.status,
      occurrences: m.occurrences,
      reviewCount: m.reviewCount,
      lastReviewedAt: m.lastReviewedAt,
      nextReviewOn: m.nextReviewOn,
      streak: m.streak,
      lastResult: m.lastResult ?? null,
      lastPassOn: m.lastPassOn ?? null,
      activeRetest: active.get(m.id) ?? null,
      due: m.status === "open" && !!m.nextReviewOn && m.nextReviewOn <= today,
      createdAt: m.createdAt,
    }));
}

function assertTopicInCourse(db: DB, courseId: number, topicId?: number | null) {
  if (!topicId) return;
  const t = db
    .select({ c: chapters.courseId })
    .from(topics)
    .innerJoin(chapters, eq(chapters.id, topics.chapterId))
    .where(eq(topics.id, topicId))
    .get();
  if (!t || t.c !== courseId) throw new HTTPException(400, { message: "Topic doesn't belong to that course" });
}

export function registerMistakeRoutes(app: Hono, ctx: RouteContext) {
  const { db, now, today } = ctx;

  app.get("/mistakes", (c) => {
    const conds: SQL[] = [];
    const courseId = Number(c.req.query("courseId"));
    if (Number.isInteger(courseId) && courseId > 0) conds.push(eq(mistakes.courseId, courseId));
    const status = c.req.query("status");
    if (status === "open" || status === "resolved") conds.push(eq(mistakes.status, status));
    let rows = mistakeRows(db, today(), conds.length ? and(...conds) : undefined);
    if (c.req.query("due") === "1") rows = rows.filter((m) => m.due);
    return c.json(rows);
  });

  app.post("/mistakes", async (c) => {
    const input = await body(c.req, mistakeCreateSchema);
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, input.courseId)).get()) notFound("Course");
    assertTopicInCourse(db, input.courseId, input.topicId);
    const [row] = db
      .insert(mistakes)
      .values({
        courseId: input.courseId,
        topicId: input.topicId ?? null,
        conversationId: input.conversationId ?? null,
        summary: input.summary,
        detail: input.detail,
        origin: "manual",
        nextReviewOn: nextReviewDate(today(), 0),
        createdAt: now().toISOString(),
      })
      .returning({ id: mistakes.id })
      .all();
    logActivity(db, "mistake_logged", { courseId: input.courseId, data: { summary: input.summary } });
    return c.json(mistakeRows(db, today(), eq(mistakes.id, row!.id))[0], 201);
  });

  app.patch("/mistakes/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, mistakeUpdateSchema);
    const m = db.select().from(mistakes).where(eq(mistakes.id, id)).get();
    if (!m) notFound("Mistake");
    assertTopicInCourse(db, m.courseId, input.topicId);
    const { reviewed, ...rest } = input;
    const patch: Partial<typeof mistakes.$inferInsert> = { ...rest };
    if (reviewed) {
      patch.reviewCount = m.reviewCount + 1;
      patch.lastReviewedAt = now().toISOString();
      patch.nextReviewOn = nextReviewDate(today(), m.reviewCount + 1);
    }
    if (input.status === "open" && m.status === "resolved") Object.assign(patch, { nextReviewOn: today(), streak: 0, lastPassOn: null });
    db.update(mistakes).set(patch).where(eq(mistakes.id, id)).run();
    return c.json(mistakeRows(db, today(), eq(mistakes.id, id))[0]);
  });

  /**
   * Targeted retest: opens a Guided Solve conversation asking for one original question
   * aimed at this mistake (no AI call; the student presses Send). Reuses a retest in progress.
   */
  app.post("/mistakes/:id/retest", (c) => {
    const id = idParam(c.req.param("id"));
    const m = db.select().from(mistakes).where(eq(mistakes.id, id)).get();
    if (!m) notFound("Mistake");
    if (m.status !== "open") throw new HTTPException(409, { message: "This mistake is resolved. Reopen it to retest." });
    const topic = m.topicId ? db.select().from(topics).where(eq(topics.id, m.topicId)).get() : undefined;
    const course = db.select().from(courses).where(eq(courses.id, m.courseId)).get()!;
    const draft = retestDraft(m.summary, topic?.title ?? `${course.name}${course.code ? " " + course.code : ""}`);
    const existing = db
      .select()
      .from(solveAttempts)
      .where(and(eq(solveAttempts.mistakeId, id), eq(solveAttempts.status, "active")))
      .get();
    if (existing?.conversationId) {
      const out: RetestStart = { attemptId: existing.id, conversationId: existing.conversationId, draft };
      return c.json(out);
    }
    const stamp = now().toISOString();
    const [conv] = db
      .insert(conversations)
      .values({
        courseId: m.courseId,
        chapterId: topic?.chapterId ?? null,
        topicId: topic?.id ?? null,
        mode: "guided",
        title: `Retest · ${m.summary}`.slice(0, 120),
        useMaterials: true,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: conversations.id })
      .all();
    const [a] = db
      .insert(solveAttempts)
      .values({
        courseId: m.courseId,
        chapterId: topic?.chapterId ?? null,
        topicId: topic?.id ?? null,
        conversationId: conv!.id,
        mistakeId: id,
        source: "generated",
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: solveAttempts.id })
      .all();
    const out: RetestStart = { attemptId: a!.id, conversationId: conv!.id, draft };
    return c.json(out, 201);
  });

  app.delete("/mistakes/:id", (c) => {
    const res = db.delete(mistakes).where(eq(mistakes.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Mistake");
    return c.body(null, 204);
  });
}
