/**
 * Guided solving: start a problem attempt (the student's own problem or an original
 * question the tutor sets), work it in a Guided Solve conversation with explicit hint
 * levels (counted in routes/tutor.ts), then submit a final answer that is checked by
 * calculation (verify/answers.ts) against the tutor's hidden reference or the student's
 * own answer key. Uncertain checks go to the student for review; nothing is ever marked
 * wrong on a model's say-so. Leaving an attempt has no effect; discarding it neither.
 * Starting makes no AI call: it only opens the conversation with a suggested message.
 */
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AnswerCheck, SolveAttempt, SolveFinish, SolveStart } from "../../shared/api";
import { addDays, solveReviewSchema, solveStartSchema, solveSubmitSchema, type TopicStatus } from "../../shared/domain";
import { applyRetest, mistakeFromSolve } from "../../shared/retest";
import { SOLVE_OUTCOME_LABEL, problemMessage, solveOutcome, statusAfterSolve, type SolveOutcome } from "../../shared/solve";
import type { DB } from "../db/client";
import { chapters, conversations, courses, mistakes, solveAttempts, topics } from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import { courseRef, logActivity } from "../services";
import { mistakeKey } from "../tutor";
import { detectKind, overallVerdict, verifyAnswer, type PartCheck, type ReferenceAnswer } from "../verify/answers";
import { placeIn } from "./notes";

const STATUS_RANK: Record<TopicStatus, number> = { not_started: 0, learning: 1, reviewing: 2, confident: 3 };
type Row = typeof solveAttempts.$inferSelect;

const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** The references used to check: the student's answer key wins over the tutor's reference for the same part. */
function referencesFor(a: Row): ReferenceAnswer[] {
  const tutor = parse<ReferenceAnswer[]>(a.referenceAnswers, []);
  const key = parse<Record<string, string>>(a.answerKey, {});
  const out = new Map<string, ReferenceAnswer>();
  for (const r of tutor) out.set(r.part, r);
  for (const [part, value] of Object.entries(key)) {
    if (!value.trim()) continue;
    const t = out.get(part);
    out.set(part, { part, kind: t?.kind && t.kind !== "text" ? t.kind : detectKind(value), value, variable: t?.variable, check: t?.kind === "expression" || t?.kind === "roots" ? t.check : undefined, source: "student" });
  }
  return [...out.values()];
}

function toApi(a: Row, c: typeof courses.$inferSelect, ch: typeof chapters.$inferSelect | null, t: typeof topics.$inferSelect | null): SolveAttempt {
  const refs = parse<ReferenceAnswer[]>(a.referenceAnswers, []);
  const checks = parse<AnswerCheck[]>(a.verification, []);
  const checked = a.status !== "active";
  return {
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
    expectedParts: [...new Set(refs.map((r) => r.part))],
    answers: parse<Record<string, string>>(a.answers, {}),
    verification: checks,
    verdict: a.verdict ?? null,
    evidence: a.evidence ?? null,
    // Reference values are only revealed once the answer has been checked.
    references: checked
      ? referencesFor(a).map((r) => ({
          part: r.part,
          value: r.value || (r.check ?? ""),
          source: r.source,
          checked: checks.find((x) => x.part === r.part)?.referenceChecked ?? false,
        }))
      : [],
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    finishedAt: a.finishedAt,
  };
}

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
    .map(({ a, c, ch, t }) => toApi(a, c, ch, t));
}

/** Store the tutor's hidden reference answers on an active attempt (latest per part wins). */
export function storeReferences(db: DB, conversationId: number, refs: ReferenceAnswer[], stamp: string) {
  if (!refs.length) return;
  const a = db
    .select()
    .from(solveAttempts)
    .where(and(eq(solveAttempts.conversationId, conversationId), eq(solveAttempts.status, "active")))
    .get();
  if (!a) return;
  const merged = new Map(parse<ReferenceAnswer[]>(a.referenceAnswers, []).map((r) => [r.part, r]));
  for (const r of refs) merged.set(r.part, r);
  db.update(solveAttempts)
    .set({ referenceAnswers: JSON.stringify([...merged.values()]), updatedAt: stamp })
    .where(eq(solveAttempts.id, a.id))
    .run();
}

export function registerSolveRoutes(app: Hono, ctx: RouteContext) {
  const { db, now, today } = ctx;
  const one = (id: number) => solveRows(db, eq(solveAttempts.id, id), 1)[0] ?? notFound("Attempt");
  const row = (id: number) => db.select().from(solveAttempts).where(eq(solveAttempts.id, id)).get() ?? notFound("Attempt");

  /**
   * Record a checked outcome and its consequences: topic status (only upwards, and only
   * independent correct work counts as more than "learning"), retest scoring, and a
   * notebook entry when the solve wasn't independent. Abandoned/unfinished attempts never get here.
   */
  function finalize(a: Row, correct: boolean, evidence: "verified" | "reviewed", note: string): SolveFinish {
    const outcome: SolveOutcome = solveOutcome({ highestHint: a.highestHint, correct });
    const stamp = now().toISOString();
    db.update(solveAttempts)
      .set({ status: "finished", outcome, evidence, verdict: correct ? "correct" : "incorrect", note: note || a.note, finishedAt: stamp, updatedAt: stamp })
      .where(eq(solveAttempts.id, a.id))
      .run();

    if (a.topicId) {
      const t = db.select().from(topics).where(eq(topics.id, a.topicId)).get();
      if (t) {
        let target: TopicStatus = statusAfterSolve(outcome);
        if (outcome === "correct_alone") {
          // "Confident" needs independent correct solves on at least two different days.
          const days = new Set(
            db
              .select({ f: solveAttempts.finishedAt })
              .from(solveAttempts)
              .where(and(eq(solveAttempts.topicId, t.id), eq(solveAttempts.outcome, "correct_alone")))
              .all()
              .map((r) => (r.f ? r.f.slice(0, 10) : "")),
          );
          if (days.size >= 2) target = "confident";
        }
        const set: Partial<typeof topics.$inferInsert> = { lastStudiedAt: stamp };
        if (STATUS_RANK[target] > STATUS_RANK[t.status]) Object.assign(set, { status: target, statusChangedAt: stamp });
        db.update(topics).set(set).where(eq(topics.id, t.id)).run();
      }
    }
    logActivity(db, "session_logged", {
      courseId: a.courseId,
      topicId: a.topicId,
      data: { source: a.mistakeId ? "retest" : "guided_solve", outcome: SOLVE_OUTCOME_LABEL[outcome], hints: a.hints, evidence },
    });

    let retest: SolveFinish["retest"] = null;
    let loggedMistakeId: number | null = null;
    const m = a.mistakeId ? db.select().from(mistakes).where(eq(mistakes.id, a.mistakeId)).get() : undefined;
    if (m) {
      const r = applyRetest(m, outcome, today());
      db.update(mistakes)
        .set({
          reviewCount: r.reviewCount,
          streak: r.streak,
          lastResult: r.lastResult,
          lastPassOn: r.lastPassOn,
          lastReviewedAt: stamp,
          nextReviewOn: r.nextReviewOn,
          ...(r.resolve ? { status: "resolved" as const } : {}),
          ...(r.countsAsOccurrence ? { occurrences: m.occurrences + 1 } : {}),
        })
        .where(eq(mistakes.id, m.id))
        .run();
      retest = { result: r.lastResult, resolved: r.resolve, sameDay: r.sameDay, nextReviewOn: r.nextReviewOn };
    } else {
      const subject =
        (a.topicId && db.select({ t: topics.title }).from(topics).where(eq(topics.id, a.topicId)).get()?.t) ||
        (a.chapterId && db.select({ t: chapters.title }).from(chapters).where(eq(chapters.id, a.chapterId)).get()?.t) ||
        "";
      // If the tutor already pinned down the misconception in this conversation, that precise entry is
      // what to retest: don't add a vague duplicate (unless the student wrote their own note).
      const pinned = a.conversationId
        ? db
            .select({ id: mistakes.id })
            .from(mistakes)
            .where(and(eq(mistakes.conversationId, a.conversationId), eq(mistakes.origin, "tutor"), eq(mistakes.status, "open")))
            .get()
        : undefined;
      const entry = pinned && !note.trim() ? null : mistakeFromSolve({ outcome, note, problem: a.problem, subject });
      if (pinned && !entry) loggedMistakeId = pinned.id;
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
          const [ins] = db
            .insert(mistakes)
            .values({
              courseId: a.courseId,
              topicId: a.topicId,
              conversationId: a.conversationId,
              summary: entry.summary,
              detail: entry.detail,
              origin: "solve",
              nextReviewOn: addDays(today(), 1),
              createdAt: stamp,
            })
            .returning({ id: mistakes.id })
            .all();
          loggedMistakeId = ins!.id;
          logActivity(db, "mistake_logged", { courseId: a.courseId, data: { summary: entry.summary } });
        }
      }
    }
    return { ...one(a.id), retest, loggedMistakeId };
  }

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

  /**
   * Submit final answers. Each part is checked by calculation against the student's answer
   * key (if given) or the tutor's hidden reference. Correct or definitely incorrect → the
   * attempt is finished; anything uncertain → "review" (no consequences until the student decides).
   */
  app.post("/solve/:id/submit", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, solveSubmitSchema);
    const a = row(id);
    if (a.status !== "active") throw new HTTPException(409, { message: "This attempt has already been checked" });
    const stamp = now().toISOString();
    const answers = Object.fromEntries(Object.entries(input.answers).map(([k, v]) => [k.trim(), v.trim()]));
    const answerKey = Object.fromEntries(Object.entries(input.answerKey).map(([k, v]) => [k.trim(), v.trim()]).filter(([, v]) => v));
    db.update(solveAttempts)
      .set({ answers: JSON.stringify(answers), answerKey: JSON.stringify(answerKey), updatedAt: stamp })
      .where(eq(solveAttempts.id, id))
      .run();
    const fresh = row(id);
    const refs = referencesFor(fresh);
    const parts = [...new Set([...refs.map((r) => r.part), ...Object.keys(answers)])];
    const checks: PartCheck[] = parts.map((part) => {
      const ref = refs.find((r) => r.part === part);
      if (!ref)
        return {
          part,
          verdict: "review",
          reasons: ["There's no reference answer for this part (the tutor didn't record one and no answer key was entered), so it needs checking by eye."],
          referenceChecked: false,
        };
      return verifyAnswer(answers[part] ?? "", ref);
    });
    const verdict = overallVerdict(checks);
    db.update(solveAttempts)
      .set({ verification: JSON.stringify(checks), verdict, note: input.note, updatedAt: stamp, ...(verdict === "review" ? { status: "review" as const } : {}) })
      .where(eq(solveAttempts.id, id))
      .run();
    if (verdict === "review") return c.json({ ...one(id), retest: null, loggedMistakeId: null } satisfies SolveFinish);
    return c.json(finalize(row(id), verdict === "correct", "verified", input.note));
  });

  /** The student's decision on a flagged answer, after comparing with the working or mark scheme. */
  app.post("/solve/:id/review", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, solveReviewSchema);
    const a = row(id);
    if (a.status !== "review") throw new HTTPException(409, { message: "This attempt isn't waiting for review" });
    return c.json(finalize(a, input.correct, "reviewed", input.note || a.note));
  });

  /** Discard an attempt: it stays in the history as abandoned and has no effect on mistakes or mastery. */
  app.post("/solve/:id/abandon", (c) => {
    const id = idParam(c.req.param("id"));
    const a = row(id);
    if (a.status === "finished") throw new HTTPException(409, { message: "This attempt is already finished" });
    if (a.status === "abandoned") return c.json(one(id));
    db.update(solveAttempts).set({ status: "abandoned", updatedAt: now().toISOString() }).where(eq(solveAttempts.id, id)).run();
    return c.json(one(id));
  });

  /** Deletes the attempt record only; the conversation stays in the tutor history. */
  app.delete("/solve/:id", (c) => {
    const res = db.delete(solveAttempts).where(eq(solveAttempts.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Attempt");
    return c.body(null, 204);
  });
}
