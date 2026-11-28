/**
 * HTTP API. `createApp` is pure (no listening, no globals) so tests can call
 * `app.request()` against an in-memory database.
 */
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ApiError, SessionWithRefs } from "../shared/api";
import {
  chapterCreateSchema,
  chapterUpdateSchema,
  courseCreateSchema,
  courseUpdateSchema,
  examCreateSchema,
  examUpdateSchema,
  outlineImportSchema,
  paperUpdateSchema,
  reorderSchema,
  resourceCreateSchema,
  resourceUpdateSchema,
  sessionCreateSchema,
  todayISO,
  topicCreateSchema,
  topicUpdateSchema,
} from "../shared/domain";
import Database from "better-sqlite3";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { backupDatabase, type DB } from "./db/client";
import {
  activity,
  chapters,
  courses,
  conversations,
  documentCourseLinks,
  flashcardReviews,
  flashcards,
  revisionNotes,
  solveAttempts,
  revisionBlocks,
  revisionPlans,
  documentPages,
  documents,
  examTopics,
  exams,
  messages,
  mistakes,
  papers,
  resources,
  studySessions,
  topics,
} from "./db/schema";
import { insertOutline } from "./db/seed";
import { body, idParam, notFound, type RouteContext } from "./http";
import { createRegistry, type AiRegistry } from "./ai/registry";
import type { OcrRunner } from "./materials/ocr";
import { createExtractionQueue } from "./materials/store";
import { registerNotebookRoutes } from "./routes/notebooks";
import { registerDocumentRoutes } from "./routes/documents";
import { registerRevisionRoutes } from "./routes/revision";
import { registerMistakeRoutes } from "./routes/mistakes";
import { registerNoteRoutes } from "./routes/notes";
import { registerSolveRoutes } from "./routes/solve";
import { registerEbookRoutes } from "./routes/ebooks";
import { registerTutorRoutes } from "./routes/tutor";
import {
  buildExams,
  courseRef,
  getCourseDetail,
  getOverview,
  getTopicDetail,
  listCourseSummaries,
  listExams,
  logActivity,
} from "./services";

export interface AppOptions {
  db: DB;
  /** Folder holding uploads etc. (the database lives here too in production). */
  dataDir: string;
  /** AI providers; defaults to none configured. */
  ai?: AiRegistry;
  /** Injectable clock so tests can pin "today". */
  now?: () => Date;
  /** On-device text recognition for scanned pages (macOS); none in tests unless injected. */
  ocr?: OcrRunner | null;
}

export function createApp({ db, dataDir, ai = createRegistry([]), now = () => new Date(), ocr = null }: AppOptions) {
  const today = () => todayISO(now());
  const app = new Hono().basePath("/api");
  const queue = createExtractionQueue(db, dataDir, ocr);
  const ctx: RouteContext = { db, dataDir, now, today, queue, ai };

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const payload: ApiError = { error: err.message };
      if (Array.isArray(err.cause)) payload.issues = err.cause as ApiError["issues"];
      return c.json(payload, err.status);
    }
    console.error(err);
    return c.json({ error: "Something went wrong on the server" } satisfies ApiError, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  // ---------------------------------------------------------------- overview
  app.get("/overview", (c) => c.json(getOverview(db, today())));

  // ----------------------------------------------------------------- courses
  app.get("/courses", (c) =>
    c.json(listCourseSummaries(db, today(), { includeArchived: c.req.query("archived") === "1" })),
  );

  app.post("/courses", async (c) => {
    const input = await body(c.req, courseCreateSchema);
    const [{ p } = { p: null }] = db.select({ p: max(courses.position) }).from(courses).all();
    const [row] = db
      .insert(courses)
      .values({ ...input, position: (p ?? -1) + 1 })
      .returning()
      .all();
    logActivity(db, "course_created", { courseId: row!.id });
    return c.json(getCourseDetail(db, row!.id, today()), 201);
  });

  app.get("/courses/:id", (c) => {
    const d = getCourseDetail(db, idParam(c.req.param("id")), today());
    return d ? c.json(d) : notFound("Course");
  });

  app.patch("/courses/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, courseUpdateSchema);
    const res = db.update(courses).set(input).where(eq(courses.id, id)).run();
    if (res.changes === 0) notFound("Course");
    return c.json(getCourseDetail(db, id, today()));
  });

  app.delete("/courses/:id", (c) => {
    const res = db.delete(courses).where(eq(courses.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Course");
    return c.body(null, 204);
  });

  app.post("/courses/:id/outline", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, id)).get()) notFound("Course");
    const { text } = await body(c.req, outlineImportSchema);
    const [{ p } = { p: null }] = db
      .select({ p: max(chapters.position) })
      .from(chapters)
      .where(eq(chapters.courseId, id))
      .all();
    const result = insertOutline(db, id, text, (p ?? -1) + 1);
    if (result.chapters === 0) throw new HTTPException(400, { message: "No chapters found in that text" });
    logActivity(db, "outline_imported", { courseId: id, data: result });
    return c.json({ ...result, course: getCourseDetail(db, id, today()) });
  });

  // ------------------------------------------------------------------ papers
  app.patch("/papers/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, paperUpdateSchema);
    const current = db.select().from(papers).where(eq(papers.id, id)).get();
    if (!current) notFound("Paper");
    const patch: Partial<typeof papers.$inferInsert> = { ...input };
    if (input.status && input.status !== current.status) {
      patch.statusChangedAt = now().toISOString();
      logActivity(db, "paper_status", {
        courseId: current.courseId,
        data: { paper: `${current.code} (${current.short})`, from: current.status, to: input.status },
      });
    }
    if (Object.keys(patch).length) db.update(papers).set(patch).where(eq(papers.id, id)).run();
    return c.json(getCourseDetail(db, current.courseId, today()));
  });

  // ---------------------------------------------------------------- chapters
  app.post("/courses/:id/chapters", async (c) => {
    const courseId = idParam(c.req.param("id"));
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get())
      notFound("Course");
    const input = await body(c.req, chapterCreateSchema);
    const [{ p } = { p: null }] = db
      .select({ p: max(chapters.position) })
      .from(chapters)
      .where(eq(chapters.courseId, courseId))
      .all();
    const [row] = db
      .insert(chapters)
      .values({ courseId, title: input.title, description: input.description ?? "", position: (p ?? -1) + 1 })
      .returning()
      .all();
    return c.json(row, 201);
  });

  app.put("/courses/:id/chapters/order", async (c) => {
    const courseId = idParam(c.req.param("id"));
    const { ids } = await body(c.req, reorderSchema);
    const owned = db
      .select({ id: chapters.id })
      .from(chapters)
      .where(and(eq(chapters.courseId, courseId), inArray(chapters.id, ids)))
      .all();
    if (owned.length !== ids.length) throw new HTTPException(400, { message: "Unknown chapter in order" });
    db.transaction((tx) => {
      ids.forEach((id, i) => tx.update(chapters).set({ position: i }).where(eq(chapters.id, id)).run());
    });
    return c.json({ ok: true });
  });

  app.patch("/chapters/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, chapterUpdateSchema);
    const [row] = db.update(chapters).set(input).where(eq(chapters.id, id)).returning().all();
    return row ? c.json(row) : notFound("Chapter");
  });

  app.delete("/chapters/:id", (c) => {
    const res = db.delete(chapters).where(eq(chapters.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Chapter");
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ topics
  app.post("/chapters/:id/topics", async (c) => {
    const chapterId = idParam(c.req.param("id"));
    if (!db.select({ id: chapters.id }).from(chapters).where(eq(chapters.id, chapterId)).get())
      notFound("Chapter");
    const input = await body(c.req, topicCreateSchema);
    const [{ p } = { p: null }] = db
      .select({ p: max(topics.position) })
      .from(topics)
      .where(eq(topics.chapterId, chapterId))
      .all();
    const [row] = db
      .insert(topics)
      .values({ chapterId, title: input.title, position: (p ?? -1) + 1 })
      .returning()
      .all();
    return c.json(row, 201);
  });

  app.put("/chapters/:id/topics/order", async (c) => {
    const chapterId = idParam(c.req.param("id"));
    const { ids } = await body(c.req, reorderSchema);
    const owned = db
      .select({ id: topics.id })
      .from(topics)
      .where(and(eq(topics.chapterId, chapterId), inArray(topics.id, ids)))
      .all();
    if (owned.length !== ids.length) throw new HTTPException(400, { message: "Unknown topic in order" });
    db.transaction((tx) => {
      ids.forEach((id, i) => tx.update(topics).set({ position: i }).where(eq(topics.id, id)).run());
    });
    return c.json({ ok: true });
  });

  /** Quick find for the command palette: topics whose title contains every word typed. */
  app.get("/topics/find", (c) => {
    const words = (c.req.query("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    if (!words.length) return c.json([]);
    const rows = db
      .select({
        id: topics.id,
        title: topics.title,
        status: topics.status,
        chapterTitle: chapters.title,
        courseId: courses.id,
        courseName: courses.name,
        courseCode: courses.code,
        color: courses.color,
        curriculum: courses.curriculum,
      })
      .from(topics)
      .innerJoin(chapters, eq(chapters.id, topics.chapterId))
      .innerJoin(courses, eq(courses.id, chapters.courseId))
      .where(and(eq(courses.archived, false), ...words.map((w) => sql`instr(lower(${topics.title}), ${w}) > 0`)))
      .orderBy(asc(sql`length(${topics.title})`))
      .limit(8)
      .all();
    return c.json(rows);
  });

  app.get("/topics/:id", (c) => {
    const t = getTopicDetail(db, idParam(c.req.param("id")), today());
    return t ? c.json(t) : notFound("Topic");
  });

  app.patch("/topics/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, topicUpdateSchema);
    const current = db
      .select({ status: topics.status, courseId: chapters.courseId })
      .from(topics)
      .innerJoin(chapters, eq(chapters.id, topics.chapterId))
      .where(eq(topics.id, id))
      .get();
    if (!current) notFound("Topic");
    const patch: Partial<typeof topics.$inferInsert> = { ...input };
    if (input.status && input.status !== current.status) {
      patch.statusChangedAt = now().toISOString();
      logActivity(db, "topic_status", {
        courseId: current.courseId,
        topicId: id,
        data: { from: current.status, to: input.status },
      });
    }
    if (Object.keys(patch).length) db.update(topics).set(patch).where(eq(topics.id, id)).run();
    return c.json(getTopicDetail(db, id, today()));
  });

  app.delete("/topics/:id", (c) => {
    const res = db.delete(topics).where(eq(topics.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Topic");
    return c.body(null, 204);
  });

  // --------------------------------------------------------------- resources
  app.post("/topics/:id/resources", async (c) => {
    const topicId = idParam(c.req.param("id"));
    if (!db.select({ id: topics.id }).from(topics).where(eq(topics.id, topicId)).get()) notFound("Topic");
    const input = await body(c.req, resourceCreateSchema);
    const [row] = db.insert(resources).values({ ...input, topicId }).returning().all();
    return c.json(row, 201);
  });

  app.patch("/resources/:id", async (c) => {
    const input = await body(c.req, resourceUpdateSchema);
    const [row] = db
      .update(resources)
      .set(input)
      .where(eq(resources.id, idParam(c.req.param("id"))))
      .returning()
      .all();
    return row ? c.json(row) : notFound("Resource");
  });

  app.delete("/resources/:id", (c) => {
    const res = db.delete(resources).where(eq(resources.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Resource");
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------- exams
  function setExamTopics(examId: number, courseId: number, topicIds: number[]) {
    const valid = topicIds.length
      ? db
          .select({ id: topics.id })
          .from(topics)
          .innerJoin(chapters, eq(chapters.id, topics.chapterId))
          .where(and(eq(chapters.courseId, courseId), inArray(topics.id, topicIds)))
          .all()
          .map((r) => r.id)
      : [];
    db.transaction((tx) => {
      tx.delete(examTopics).where(eq(examTopics.examId, examId)).run();
      if (valid.length) tx.insert(examTopics).values(valid.map((topicId) => ({ examId, topicId }))).run();
    });
  }

  function examOut(id: number) {
    const row = db.select().from(exams).where(eq(exams.id, id)).get();
    if (!row) return null;
    const course = db.select().from(courses).where(eq(courses.id, row.courseId)).get()!;
    return { ...buildExams(db, [row], today())[0]!, course: courseRef(course) };
  }

  app.get("/exams", (c) => c.json(listExams(db, today())));

  function assertPaperInCourse(paperId: number | null | undefined, courseId: number) {
    if (paperId == null) return;
    const p = db.select({ courseId: papers.courseId }).from(papers).where(eq(papers.id, paperId)).get();
    if (!p || p.courseId !== courseId)
      throw new HTTPException(400, { message: "That paper doesn't belong to the exam's course" });
  }

  app.post("/exams", async (c) => {
    const { topicIds, ...input } = await body(c.req, examCreateSchema);
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, input.courseId)).get())
      notFound("Course");
    assertPaperInCourse(input.paperId, input.courseId);
    const [row] = db.insert(exams).values(input).returning().all();
    if (topicIds) setExamTopics(row!.id, row!.courseId, topicIds);
    logActivity(db, "exam_created", { courseId: row!.courseId, data: { title: row!.title, date: row!.date } });
    return c.json(examOut(row!.id), 201);
  });

  app.get("/exams/:id", (c) => {
    const e = examOut(idParam(c.req.param("id")));
    return e ? c.json(e) : notFound("Exam");
  });

  app.patch("/exams/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const { topicIds, ...input } = await body(c.req, examUpdateSchema);
    const existing = db.select().from(exams).where(eq(exams.id, id)).get();
    if (!existing) notFound("Exam");
    const courseId = input.courseId ?? existing.courseId;
    if (input.courseId && input.courseId !== existing.courseId && input.paperId === undefined) input.paperId = null;
    assertPaperInCourse(input.paperId, courseId);
    if (Object.keys(input).length) db.update(exams).set(input).where(eq(exams.id, id)).run();
    if (topicIds) setExamTopics(id, courseId, topicIds);
    else if (courseId !== existing.courseId) setExamTopics(id, courseId, []);
    return c.json(examOut(id));
  });

  app.delete("/exams/:id", (c) => {
    const res = db.delete(exams).where(eq(exams.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Exam");
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- sessions
  app.get("/sessions", (c) => {
    const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 500);
    const rows = db
      .select({ s: studySessions, course: courses, topicTitle: topics.title })
      .from(studySessions)
      .innerJoin(courses, eq(courses.id, studySessions.courseId))
      .leftJoin(topics, eq(topics.id, studySessions.topicId))
      .orderBy(sql`${studySessions.date} desc`, sql`${studySessions.id} desc`)
      .limit(limit)
      .all();
    const out: SessionWithRefs[] = rows.map((r) => ({
      ...r.s,
      course: courseRef(r.course),
      topic: r.s.topicId && r.topicTitle ? { id: r.s.topicId, title: r.topicTitle } : null,
    }));
    return c.json(out);
  });

  app.post("/sessions", async (c) => {
    const input = await body(c.req, sessionCreateSchema);
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, input.courseId)).get())
      notFound("Course");
    if (input.topicId) {
      const t = db
        .select({ courseId: chapters.courseId })
        .from(topics)
        .innerJoin(chapters, eq(chapters.id, topics.chapterId))
        .where(eq(topics.id, input.topicId))
        .get();
      if (!t || t.courseId !== input.courseId)
        throw new HTTPException(400, { message: "Topic does not belong to that course" });
    }
    const date = input.date ?? today();
    const [row] = db
      .insert(studySessions)
      .values({ ...input, topicId: input.topicId ?? null, date })
      .returning()
      .all();
    if (input.topicId) {
      db.update(topics).set({ lastStudiedAt: now().toISOString() }).where(eq(topics.id, input.topicId)).run();
    }
    logActivity(db, "session_logged", {
      courseId: input.courseId,
      topicId: input.topicId ?? null,
      data: { minutes: input.minutes },
    });
    return c.json(row, 201);
  });

  app.delete("/sessions/:id", (c) => {
    const res = db.delete(studySessions).where(eq(studySessions.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Session");
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ backup
  /** Snapshot the database to data/backups and verify the copy opens cleanly. */
  app.post("/backup", (c) => {
    if (!dataDir) throw new HTTPException(400, { message: "No data folder" });
    const file = backupDatabase(db.$client, join(dataDir, "backups"), "manual");
    const copy = new Database(file, { readonly: true });
    try {
      const integrity = copy.pragma("integrity_check", { simple: true }) as string;
      const courseCount = (copy.prepare("select count(*) as n from courses").get() as { n: number }).n;
      return c.json({ file: basename(file), size: statSync(file).size, integrity, courseCount }, integrity === "ok" ? 201 : 500);
    } finally {
      copy.close();
    }
  });

  // ------------------------------------------------------------------ export
  app.get("/export", (c) => {
    const dump = {
      app: "StudyOS",
      version: 1,
      exportedAt: now().toISOString(),
      courses: db.select().from(courses).orderBy(asc(courses.id)).all(),
      chapters: db.select().from(chapters).orderBy(asc(chapters.id)).all(),
      topics: db.select().from(topics).orderBy(asc(topics.id)).all(),
      resources: db.select().from(resources).orderBy(asc(resources.id)).all(),
      papers: db.select().from(papers).orderBy(asc(papers.id)).all(),
      exams: db.select().from(exams).orderBy(asc(exams.id)).all(),
      examTopics: db.select().from(examTopics).all(),
      studySessions: db.select().from(studySessions).orderBy(asc(studySessions.id)).all(),
      activity: db.select().from(activity).orderBy(asc(activity.id)).all(),
      documents: db.select().from(documents).orderBy(asc(documents.id)).all(),
      documentPages: db.select().from(documentPages).orderBy(asc(documentPages.id)).all(),
      documentCourseLinks: db.select().from(documentCourseLinks).all(),
      revisionPlans: db.select().from(revisionPlans).all(),
      revisionBlocks: db.select().from(revisionBlocks).all(),
      revisionNotes: db.select().from(revisionNotes).orderBy(asc(revisionNotes.id)).all(),
      flashcards: db.select().from(flashcards).orderBy(asc(flashcards.id)).all(),
      flashcardReviews: db.select().from(flashcardReviews).orderBy(asc(flashcardReviews.id)).all(),
      solveAttempts: db.select().from(solveAttempts).orderBy(asc(solveAttempts.id)).all(),
      conversations: db.select().from(conversations).orderBy(asc(conversations.id)).all(),
      messages: db.select().from(messages).orderBy(asc(messages.id)).all(),
      mistakes: db.select().from(mistakes).orderBy(asc(mistakes.id)).all(),
      note: "Uploaded files themselves are in the data/uploads folder (not included in this JSON).",
    };
    c.header("Content-Disposition", `attachment; filename="studyos-backup-${today()}.json"`);
    return c.json(dump);
  });

  const notebooks = registerNotebookRoutes(app, ctx);
  registerDocumentRoutes(app, ctx);
  registerTutorRoutes(app, ctx);
  registerMistakeRoutes(app, ctx);
  registerRevisionRoutes(app, ctx);
  registerNoteRoutes(app, ctx);
  registerSolveRoutes(app, ctx);
  registerEbookRoutes(app, ctx);

  app.notFound((c) => c.json({ error: "Not found" } satisfies ApiError, 404));

  return Object.assign(app, { queue, notebooks });
}
