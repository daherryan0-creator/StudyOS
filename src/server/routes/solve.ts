/**
 * Guided solving: start a problem attempt (the student's own problem or an original
 * question the tutor sets), work it in a Guided Solve conversation with explicit hint
 * levels (counted in routes/tutor.ts), then finish with an honest outcome.
 * Starting makes no AI call: it only opens the conversation with a suggested message.
 */
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { SolveAttempt, SolveStart } from "../../shared/api";
import { addDays, solveFinishSchema, solveStartSchema, type TopicStatus } from "../../shared/domain";
import { SOLVE_OUTCOME_LABEL, problemMessage, solveOutcome, statusAfterSolve } from "../../shared/solve";
import type { DB } from "../db/client";
import { chapters, conversations, courses, mistakes, solveAttempts, topics } from "../db/schema";
import { applyRetest, mistakeFromSolve, retestPassed } from "../../shared/retest";
import { mistakeKey } from "../tutor";
import { body, idParam, notFound, type RouteContext } from "../http";
import type { SolveFinish } from "../../shared/api";
import { courseRef, logActivity } from "../services";
import { placeIn } from "./notes";

const STATUS_RANK: Record<TopicStatus, number> = { not_started: 0, learning: 1, reviewing: 2, confident: 3 };

export function solveRows(db: DB, where?: SQL, limit = 100): SolveAttempt[] {
  return db
    .select({ a: solveAttempts, c: courses, ch: chapters, t: topics })
    .from(solveAttempts)
    .innerJoin(courses, eq(courses.id, solveAttempts.courseId))
    .leftJoin(chapters, eq(chapters.id, solveAttempts.chapterId))
    .leftJoin(topics, eq(topics.id, solveAttempts.topicId))
    .where(where)
    .orderBy(desc(solveAttempts.createdAt), desc(solveAttempts.id))
    .limit(limit)
    .all()
    .map(({ a, c, ch, t }) => ({
      id: a.id,
      course: courseRef(c),
      chapter: ch ? { id: ch.id, title: ch.title } : null,
      topic: t ? { id: t.id, title: t.title } : null,
      conversationId: a.conversationId,
      mistakeId: a.mistakeId,
      source: a.source,
      problem: a.problem,
      highestHint: a.highestHint,
      hints: a.hints,
      checks: a.checks,
      status: a.status,
      outcome: a.outcome ?? null,
      note: a.note,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      finishedAt: a.finishedAt,
    }));
}

export function registerSolveRoutes(app: Hono, ctx: RouteContext) {
  const { db, now } = ctx;
  const one = (id: number) => solveRows(db, eq(solveAttempts.id, id), 1)[0] ?? notFound("Attempt");

  app.get("/solve", (c) => {
    const conds: SQL[] = [];
    const courseId = Number(c.req.query("courseId"));
    const topicId = Number(c.req.query("topicId"));
    if (courseId > 0) conds.push(eq(solveAttempts.courseId, courseId));
    if (topicId > 0) conds.push(eq(solveAttempts.topicId, topicId));
    return c.json(solveRows(db, conds.length ? and(...conds) : undefined));
  });

  app.get("/solve/by-conversation/:id", (c) => {
    const [a] = solveRows(db, eq(solveAttempts.conversationId, idParam(c.req.param("id"))), 1);
    return c.json(a ?? null);
  });

  app.post("/solve", async (c) => {
    const input = await body(c.req, solveStartSchema);
    const place = placeIn(db, input.courseId, input.chapterId, input.topicId);
    const topic = place.topicId ? db.select({ title: topics.title }).from(topics).where(eq(topics.id, place.topicId)).get() : undefined;
    const chapter = place.chapterId
      ? db.select({ title: chapters.title }).from(chapters).where(eq(chapters.id, place.chapterId)).get()
      : undefined;
    const subject = topic?.title ?? chapter?.title ?? "";
    const stamp = now().toISOString();
    const firstLine = input.problem.split("\n")[0]!.slice(0, 60);
    const [conv] = db
      .insert(conversations)
      .values({
        courseId: input.courseId,
        ...place,
        mode: "guided",
        title: `Guided solve · ${input.source === "own" ? firstLine : subject}`.slice(0, 120),
        useMaterials: true,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: conversations.id })
      .all();
    const [row] = db
      .insert(solveAttempts)
      .values({
        courseId: input.courseId,
        ...place,
        conversationId: conv!.id,
        source: input.source,
        problem: input.source === "own" ? input.problem : "",
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: solveAttempts.id })
      .all();
    const draft =
      input.source === "own"
        ? problemMessage(input.problem, input.attempt)
        : `Set me one original exam-style question on ${subject}. Then wait for my attempt: no hints until I ask.`;
    const out: SolveStart = { attempt: one(row!.id), conversationId: conv!.id, draft };
    return c.json(out, 201);
  });

  app.post("/solve/:id/finish", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, solveFinishSchema);
    const a = db.select().from(solveAttempts).where(eq(solveAttempts.id, id)).get();
    if (!a) notFound("Attempt");
    if (a.status === "finished") throw new HTTPException(409, { message: "This attempt is already finished" });
    const outcome = solveOutcome({ highestHint: a.highestHint, correct: input.correct });
    const stamp = now().toISOString();
    db.update(solveAttempts)
      .set({ status: "finished", outcome, note: input.note, finishedAt: stamp, updatedAt: stamp })
      .where(eq(solveAttempts.id, id))
      .run();
    // Topic status only ever moves up; only an unaided solve counts as "reviewing".
    const target = statusAfterSolve(outcome);
    if (a.topicId) {
      const t = db.select().from(topics).where(eq(topics.id, a.topicId)).get();
      if (t) {
        const set: Partial<typeof topics.$inferInsert> = { lastStudiedAt: stamp };
        if (target && STATUS_RANK[target] > STATUS_RANK[t.status]) Object.assign(set, { status: target, statusChangedAt: stamp });
        db.update(topics).set(set).where(eq(topics.id, t.id)).run();
      }
    }
    logActivity(db, "session_logged", {
      courseId: a.courseId,
      topicId: a.topicId,
      data: { source: a.mistakeId ? "retest" : "guided_solve", outcome: SOLVE_OUTCOME_LABEL[outcome], hints: a.hints },
    });

    let retest: SolveFinish["retest"] = null;
    let loggedMistakeId: number | null = null;
    const m = a.mistakeId ? db.select().from(mistakes).where(eq(mistakes.id, a.mistakeId)).get() : undefined;
    if (m) {
      // A targeted retest: only an unaided solve counts as a pass.
      const passed = retestPassed(outcome);
      const r = applyRetest(m, passed, ctx.today());
      db.update(mistakes)
        .set({
          reviewCount: r.reviewCount,
          streak: r.streak,
          lastResult: r.lastResult,
          lastReviewedAt: stamp,
          nextReviewOn: r.nextReviewOn,
          ...(r.resolve ? { status: "resolved" as const } : {}),
          ...(passed ? {} : { occurrences: m.occurrences + 1 }),
        })
        .where(eq(mistakes.id, m.id))
        .run();
      retest = { passed, resolved: r.resolve, nextReviewOn: r.nextReviewOn };
    } else {
      // A guided solve that wasn't unaided becomes something to retest (merged with a matching open entry).
      const subject =
        (a.topicId && db.select({ t: topics.title }).from(topics).where(eq(topics.id, a.topicId)).get()?.t) || "";
      const entry = mistakeFromSolve({ outcome, note: input.note, problem: a.problem, subject });
      if (entry) {
        const key = mistakeKey(entry.summary);
        const same = db
          .select()
          .from(mistakes)
          .where(and(eq(mistakes.courseId, a.courseId), eq(mistakes.status, "open")))
          .all()
          .find((x) => mistakeKey(x.summary) === key);
        if (same) {
          db.update(mistakes).set({ occurrences: same.occurrences + 1, streak: 0 }).where(eq(mistakes.id, same.id)).run();
          loggedMistakeId = same.id;
        } else {
          const [row] = db
            .insert(mistakes)
            .values({
              courseId: a.courseId,
              topicId: a.topicId,
              conversationId: a.conversationId,
              summary: entry.summary,
              detail: entry.detail,
              origin: "solve",
              nextReviewOn: addDays(ctx.today(), 1),
              createdAt: stamp,
            })
            .returning({ id: mistakes.id })
            .all();
          loggedMistakeId = row!.id;
          logActivity(db, "mistake_logged", { courseId: a.courseId, data: { summary: entry.summary } });
        }
      }
    }
    const out: SolveFinish = { ...one(id), retest, loggedMistakeId };
    return c.json(out);
  });

  /** Deletes the attempt record only; the conversation stays in the tutor history. */
  app.delete("/solve/:id", (c) => {
    const res = db.delete(solveAttempts).where(eq(solveAttempts.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Attempt");
    return c.body(null, 204);
  });
}
