/** Study materials: upload, library, file serving, page text, transcription, search. */
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { CourseRef, DocumentInfo, DocumentPage, SearchResult } from "../../shared/api";
import {
  DOCUMENT_KINDS,
  MAX_UPLOAD_BYTES,
  UPLOAD_MIME,
  documentLinksSchema,
  documentUpdateSchema,
  pageTextSchema,
  textDocumentSchema,
  type DocumentKind,
} from "../../shared/domain";
import type { DB } from "../db/client";
import { chapters, courses, documentCourseLinks, documentPages, documents, topics } from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import {
  deleteStoredFileIfUnused,
  mimeFromName,
  removeFromIndex,
  saveUpload,
  searchChunks,
  setPageText,
  storedPath,
} from "../materials/store";
import { costOf } from "../../shared/models";
import { USAGE_LIMIT_CODE } from "../ai/chatgpt/connection";
import { chatGPTLimitMessage, missingConsent, resolveModel, setChatGPTLimit } from "../ai/registry";
import { NO_USAGE, ProviderError } from "../ai/types";
import { checkBudget, getLimits, recordUsage, worstCaseCost } from "../ai/usage";
import { courseRef, logActivity } from "../services";
import { ocrNeedsCheck } from "../materials/ocr";

/** Empty pages, and machine-read pages with low confidence, should be checked by the student. */
function pageNeedsCheck(text: string, origin: string, confidence: number | null) {
  if (!text.trim()) return true;
  if (origin === "ebook") return (confidence ?? 1) < 0.6;
  return origin === "ocr" && ocrNeedsCheck(text, confidence);
}

export function documentInfos(db: DB, where?: SQL, ocrAvailable = false): DocumentInfo[] {
  const rows = db
    .select({ d: documents, course: courses, chapterTitle: chapters.title, topicTitle: topics.title })
    .from(documents)
    .innerJoin(courses, eq(courses.id, documents.courseId))
    .leftJoin(chapters, eq(chapters.id, documents.chapterId))
    .leftJoin(topics, eq(topics.id, documents.topicId))
    .where(where)
    .orderBy(desc(documents.id))
    .all();
  if (!rows.length) return [];
  const links = new Map<number, CourseRef[]>();
  for (const l of db
    .select({ id: documentCourseLinks.documentId, course: courses })
    .from(documentCourseLinks)
    .innerJoin(courses, eq(courses.id, documentCourseLinks.courseId))
    .where(inArray(documentCourseLinks.documentId, rows.map((r) => r.d.id)))
    .orderBy(asc(courses.id))
    .all())
    links.set(l.id, [...(links.get(l.id) ?? []), courseRef(l.course)]);
  const pageRows = db
    .select({ id: documentPages.documentId, page: documentPages.page, text: documentPages.text, origin: documentPages.origin, confidence: documentPages.confidence })
    .from(documentPages)
    .where(inArray(documentPages.documentId, rows.map((r) => r.d.id)))
    .all();
  const quality = new Map<number, { machine: number; check: number[] }>();
  for (const p of pageRows) {
    const q = quality.get(p.id) ?? { machine: 0, check: [] };
    if (p.origin === "ocr") q.machine++;
    if (pageNeedsCheck(p.text, p.origin, p.confidence)) q.check.push(p.page);
    quality.set(p.id, q);
  }
  const counts = new Map(
    db
      .select({
        id: documentPages.documentId,
        n: sql<number>`sum(case when length(trim(${documentPages.text})) > 0 then 1 else 0 end)`,
      })
      .from(documentPages)
      .where(
        inArray(
          documentPages.documentId,
          rows.map((r) => r.d.id),
        ),
      )
      .groupBy(documentPages.documentId)
      .all()
      .map((r) => [r.id, Number(r.n)]),
  );
  return rows.map(({ d, course, chapterTitle, topicTitle }) => ({
    id: d.id,
    course: courseRef(course),
    chapter: d.chapterId && chapterTitle ? { id: d.chapterId, title: chapterTitle } : null,
    topic: d.topicId && topicTitle ? { id: d.topicId, title: topicTitle } : null,
    title: d.title,
    kind: d.kind,
    source: d.source,
    originalName: d.originalName,
    mime: d.mime,
    size: d.size,
    pageCount: d.pageCount,
    textStatus: d.textStatus,
    textError: d.textError,
    pagesWithText: counts.get(d.id) ?? 0,
    machineReadPages: quality.get(d.id)?.machine ?? 0,
    pagesToCheck: (quality.get(d.id)?.check ?? []).sort((a, b) => a - b),
    ocrAvailable: ocrAvailable && (d.mime === "application/pdf" || d.mime.startsWith("image/")),
    alsoUsedIn: links.get(d.id) ?? [],
    notes: d.notes,
    createdAt: d.createdAt,
    fileUrl: d.storedName ? `/api/documents/${d.id}/file` : "",
  }));
}

function assertPlacement(db: DB, courseId: number, chapterId?: number | null, topicId?: number | null) {
  if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get()) notFound("Course");
  if (chapterId) {
    const ch = db.select({ c: chapters.courseId }).from(chapters).where(eq(chapters.id, chapterId)).get();
    if (!ch || ch.c !== courseId) throw new HTTPException(400, { message: "Chapter doesn't belong to that course" });
  }
  if (topicId) {
    const t = db
      .select({ c: chapters.courseId })
      .from(topics)
      .innerJoin(chapters, eq(chapters.id, topics.chapterId))
      .where(eq(topics.id, topicId))
      .get();
    if (!t || t.c !== courseId) throw new HTTPException(400, { message: "Topic doesn't belong to that course" });
  }
}

const optionalId = (v: unknown) => {
  const n = Number(v);
  return v === undefined || v === "" || v === "null" || !Number.isInteger(n) || n <= 0 ? null : n;
};

const TRANSCRIBE_PROMPT = `Transcribe all text in this image of a student's study material exactly, in reading order.
- Write mathematics in LaTeX: $...$ inline, $$...$$ for displayed equations.
- Keep question numbers, sub-parts and mark allocations.
- Describe any diagram or graph briefly in [square brackets], including labels and values.
- If something is illegible write [illegible]. Do not solve, explain or add anything else.`;

export function registerDocumentRoutes(app: Hono, ctx: RouteContext) {
  const { db, dataDir, queue, ai, now, today } = ctx;

  app.get("/documents", (c) => {
    const conds: SQL[] = [];
    const courseId = optionalId(c.req.query("courseId"));
    const chapterId = optionalId(c.req.query("chapterId"));
    const topicId = optionalId(c.req.query("topicId"));
    const curriculum = c.req.query("curriculum");
    const kind = c.req.query("kind");
    // A course's materials include documents linked to it from another course.
    if (courseId)
      conds.push(
        or(
          eq(documents.courseId, courseId),
          sql`${documents.id} in (select document_id from document_course_links where course_id = ${courseId})`,
        )!,
      );
    if (chapterId) conds.push(eq(documents.chapterId, chapterId));
    if (topicId) conds.push(eq(documents.topicId, topicId));
    if (curriculum === "sabis" || curriculum === "cambridge") conds.push(eq(courses.curriculum, curriculum));
    if (kind && (DOCUMENT_KINDS as readonly string[]).includes(kind)) conds.push(eq(documents.kind, kind as DocumentKind));
    return c.json(documentInfos(db, conds.length ? and(...conds) : undefined, queue.ocrAvailable));
  });

  app.post("/documents", async (c) => {
    let form: Record<string, unknown>;
    try {
      form = await c.req.parseBody({ all: true });
    } catch {
      throw new HTTPException(400, { message: "Expected a multipart form upload" });
    }
    const courseId = optionalId(form.courseId);
    if (!courseId) throw new HTTPException(400, { message: "Choose a course for this material" });
    const chapterId = optionalId(form.chapterId);
    const topicId = optionalId(form.topicId);
    assertPlacement(db, courseId, chapterId, topicId);
    const kindRaw = String(form.kind ?? "notes");
    const kind = ((DOCUMENT_KINDS as readonly string[]).includes(kindRaw) ? kindRaw : "notes") as DocumentKind;
    const source = String(form.source ?? "").trim().slice(0, 120);
    const files = ([] as unknown[]).concat(form.file ?? []).filter((f): f is File => f instanceof File);
    if (!files.length) throw new HTTPException(400, { message: "No file received" });
    const created: number[] = [];
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) throw new HTTPException(413, { message: `${file.name} is larger than 150 MB` });
      const mime = mimeFromName(file.name, file.type || "application/octet-stream");
      if (!UPLOAD_MIME[mime])
        throw new HTTPException(415, {
          message: `${file.name}: unsupported type. Use PDF, PNG/JPEG/WebP/HEIC images, or .txt/.md. Export slides and Word files as PDF first.`,
        });
      let saved;
      try {
        saved = await saveUpload(dataDir, Buffer.from(await file.arrayBuffer()), mime);
      } catch (e) {
        throw new HTTPException(400, { message: e instanceof Error ? e.message : "Upload failed" });
      }
      const dup = db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.courseId, courseId), eq(documents.sha256, saved.sha256)))
        .get();
      if (dup) {
        created.push(dup.id);
        continue;
      }
      const title =
        (files.length === 1 && typeof form.title === "string" && form.title.trim()) ||
        // "Notes_v2.pdf" → "Notes v2"; keep meaningful hyphens ("Notes - 14 pages", "2026-10-05").
        file.name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim() ||
        "Untitled";
      const [row] = db
        .insert(documents)
        .values({
          courseId,
          chapterId,
          topicId,
          title: title.slice(0, 300),
          kind,
          source,
          originalName: file.name.slice(0, 300),
          storedName: saved.storedName,
          mime: saved.mime,
          size: saved.size,
          sha256: saved.sha256,
          textStatus: "pending",
        })
        .returning({ id: documents.id })
        .all();
      created.push(row!.id);
      logActivity(db, "document_added", { courseId, data: { title } });
      void queue.enqueue(row!.id);
    }
    return c.json(documentInfos(db, inArray(documents.id, created), queue.ocrAvailable), 201);
  });

  /** Typed material, e.g. an exam question you remember. */
  app.post("/documents/text", async (c) => {
    const input = await body(c.req, textDocumentSchema);
    assertPlacement(db, input.courseId, input.chapterId, input.topicId);
    const [row] = db
      .insert(documents)
      .values({
        courseId: input.courseId,
        chapterId: input.chapterId ?? null,
        topicId: input.topicId ?? null,
        title: input.title,
        kind: input.kind,
        source: input.source || "Typed in StudyOS",
        mime: "text/markdown",
        size: Buffer.byteLength(input.text),
        textStatus: "extracted",
      })
      .returning({ id: documents.id })
      .all();
    setPageText(db, row!.id, 1, input.text, "manual");
    logActivity(db, "document_added", { courseId: input.courseId, data: { title: input.title } });
    return c.json(documentInfos(db, eq(documents.id, row!.id), queue.ocrAvailable)[0], 201);
  });

  app.get("/documents/:id", (c) => {
    const d = documentInfos(db, eq(documents.id, idParam(c.req.param("id"))), queue.ocrAvailable)[0];
    return d ? c.json(d) : notFound("Document");
  });

  app.patch("/documents/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, documentUpdateSchema);
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    const courseId = input.courseId ?? doc.courseId;
    if (input.courseId && input.courseId !== doc.courseId) {
      if (input.chapterId === undefined) input.chapterId = null;
      if (input.topicId === undefined) input.topicId = null;
    }
    assertPlacement(db, courseId, input.chapterId, input.topicId);
    db.update(documents).set(input).where(eq(documents.id, id)).run();
    return c.json(documentInfos(db, eq(documents.id, id), queue.ocrAvailable)[0]);
  });

  app.delete("/documents/:id", (c) => {
    const id = idParam(c.req.param("id"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    removeFromIndex(db, id);
    db.delete(documents).where(eq(documents.id, id)).run();
    deleteStoredFileIfUnused(db, dataDir, doc.storedName);
    return c.body(null, 204);
  });

  app.get("/documents/:id/file", (c) => {
    const doc = db.select().from(documents).where(eq(documents.id, idParam(c.req.param("id")))).get();
    if (!doc || !doc.storedName) notFound("File");
    let data: Buffer;
    try {
      data = readFileSync(storedPath(dataDir, doc.storedName));
    } catch {
      notFound("File");
    }
    const safeName = (doc.originalName || doc.title).replace(/[^\w .()-]/g, "_");
    return c.body(new Uint8Array(data), 200, {
      "Content-Type": doc.mime,
      "Content-Length": String(data.length),
      "Content-Disposition": `inline; filename="${safeName}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    });
  });

  app.get("/documents/:id/pages", (c) => {
    const id = idParam(c.req.param("id"));
    if (!db.select({ id: documents.id }).from(documents).where(eq(documents.id, id)).get()) notFound("Document");
    const pages: DocumentPage[] = db
      .select({ page: documentPages.page, text: documentPages.text, origin: documentPages.origin, confidence: documentPages.confidence, label: documentPages.label, section: documentPages.section })
      .from(documentPages)
      .where(eq(documentPages.documentId, id))
      .orderBy(asc(documentPages.page))
      .all()
      .map((p) => ({ ...p, needsCheck: pageNeedsCheck(p.text, p.origin, p.confidence) }));
    return c.json(pages);
  });

  /**
   * Choose other courses whose tutor may also use this document (e.g. a SABIS question
   * book supporting Cambridge 9702). Replaces the document's links. Nothing is copied.
   */
  /**
   * Build the document's course outline from the textbook's own contents (the chapters and sections
   * stored with its pages from the PDF bookmarks): one chapter per book chapter, titled
   * "<prefix> · Ch N <title>", one topic per section, numbered N.1, N.2 … in book order.
   * Chapters that already exist (same title) are kept and only missing topics are added.
   * End-of-chapter material and front/back matter don't become topics.
   */
  app.post("/documents/:id/outline", async (c) => {
    const id = idParam(c.req.param("id"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    const { prefix } = await body(c.req, z.object({ prefix: z.string().trim().min(1).max(60) }));
    const pages = db.select({ section: documentPages.section }).from(documentPages).where(eq(documentPages.documentId, id)).orderBy(asc(documentPages.page)).all();
    const book: { n: number; title: string; topics: string[] }[] = [];
    for (const { section } of pages) {
      const m = /^Chapter (\d+) · (.+?)(?: › (.+))?$/.exec(section);
      if (!m) continue;
      const n = Number(m[1]);
      let ch = book.find((b) => b.n === n);
      if (!ch) book.push((ch = { n, title: m[2]!, topics: [] }));
      const t = m[3];
      if (t && t !== "Summary & problems" && !ch.topics.includes(t)) ch.topics.push(t);
    }
    if (!book.length) throw new HTTPException(400, { message: "This document has no chapter structure (no PDF bookmarks were found)." });
    let addedChapters = 0;
    let addedTopics = 0;
    db.transaction((tx) => {
      const existing = tx.select().from(chapters).where(eq(chapters.courseId, doc.courseId)).all();
      let pos = existing.reduce((m, ch) => Math.max(m, ch.position), -1);
      for (const b of book.sort((a, z2) => a.n - z2.n)) {
        const title = `${prefix} · Ch ${b.n} ${b.title}`;
        let ch = existing.find((e) => e.title === title);
        if (!ch) {
          ch = tx.insert(chapters).values({ courseId: doc.courseId, title, position: ++pos }).returning().get();
          addedChapters++;
        }
        const have = tx.select().from(topics).where(eq(topics.chapterId, ch.id)).all();
        let tpos = have.reduce((m, t) => Math.max(m, t.position), -1);
        b.topics.forEach((t, i) => {
          const tt = `${t} (${b.n}.${i + 1})`;
          if (have.some((h) => h.title === tt || h.title.replace(/\s*\(\d+\.\d+\)$/, "") === t)) return;
          tx.insert(topics).values({ chapterId: ch!.id, title: tt, position: ++tpos }).run();
          addedTopics++;
        });
      }
    });
    return c.json({ chapters: book.length, addedChapters, addedTopics, topics: book.reduce((a, b) => a + b.topics.length, 0) });
  });

  app.put("/documents/:id/links", async (c) => {
    const id = idParam(c.req.param("id"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    const { courseIds } = await body(c.req, documentLinksSchema);
    const wanted = [...new Set(courseIds)].filter((cid) => cid !== doc.courseId);
    if (wanted.length) {
      const found = db.select({ id: courses.id }).from(courses).where(inArray(courses.id, wanted)).all();
      if (found.length !== wanted.length) throw new HTTPException(400, { message: "Unknown course" });
    }
    db.transaction((tx) => {
      tx.delete(documentCourseLinks).where(eq(documentCourseLinks.documentId, id)).run();
      for (const courseId of wanted) tx.insert(documentCourseLinks).values({ documentId: id, courseId }).run();
    });
    return c.json(documentInfos(db, eq(documents.id, id), queue.ocrAvailable)[0]);
  });

  /** Read pages that still have no text with on-device recognition (nothing leaves the Mac). */
  app.post("/documents/:id/ocr", (c) => {
    const id = idParam(c.req.param("id"));
    if (!db.select({ id: documents.id }).from(documents).where(eq(documents.id, id)).get()) notFound("Document");
    if (!queue.ocrAvailable) throw new HTTPException(501, { message: "On-device text recognition isn't available on this computer" });
    void queue.enqueueOcr(id);
    return c.json({ ok: true }, 202);
  });

  /** Save typed/corrected text for one page. */
  app.put("/documents/:id/pages/:page", async (c) => {
    const id = idParam(c.req.param("id"));
    const page = idParam(c.req.param("page"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    if (page > doc.pageCount) throw new HTTPException(400, { message: "No such page" });
    const { text } = await body(c.req, pageTextSchema);
    setPageText(db, id, page, text, "manual");
    return c.json({ page, text, origin: "manual", confidence: null, needsCheck: !text.trim() } satisfies DocumentPage);
  });

  /**
   * Transcribe a page with a vision-capable AI model. For images the stored
   * file is used; for PDF pages the browser sends the rendered page as PNG.
   */
  app.post("/documents/:id/pages/:page/transcribe", async (c) => {
    const id = idParam(c.req.param("id"));
    const page = idParam(c.req.param("page"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    let image: { mime: string; data: string };
    if (doc.mime.startsWith("image/")) {
      image = { mime: doc.mime, data: readFileSync(storedPath(dataDir, doc.storedName)).toString("base64") };
    } else {
      const raw = (await c.req.json().catch(() => ({}))) as { image?: string };
      const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(raw.image ?? "");
      if (!m) throw new HTTPException(400, { message: "Send the rendered page as a PNG data URL" });
      image = { mime: m[1]!, data: m[2]! };
    }
    // Transcription uses the default model (Settings → AI tutor).
    const resolved = await resolveModel(db, ai, null);
    if (!resolved.ok) throw new HTTPException(resolved.status, { message: resolved.error });
    const { provider, model: catalog, apiModel } = resolved;
    if (!catalog.vision)
      throw new HTTPException(400, {
        message: `${catalog.label} can't read images. Type the text instead, or choose a vision-capable default model.`,
      });
    const maxTokens = Math.min(getLimits(db).maxOutputTokens, 8000);
    const over = checkBudget(db, catalog, worstCaseCost(catalog, 2500, maxTokens), today());
    if (over) throw new HTTPException(402, { message: over });
    const missing = missingConsent(db, provider, ["images"]);
    if (missing.length)
      return c.json(
        {
          error: "Consent needed before sending images to this provider",
          consentRequired: { provider: provider.id, label: provider.label, scopes: missing, dataFlow: provider.dataFlow },
        },
        409,
      );
    let text = "";
    let usage = NO_USAGE;
    let servedBy = apiModel;
    try {
      for await (const ev of provider.stream({
        model: apiModel,
        system: "You transcribe study materials accurately. Output only the transcription.",
        messages: [{ role: "user", content: TRANSCRIBE_PROMPT, images: [image] }],
        maxTokens,
      })) {
        if (ev.type === "text") text += ev.text;
        else {
          usage = ev.usage;
          servedBy = ev.model;
        }
      }
      recordUsage(db, { provider: provider.id, model: servedBy, purpose: "transcribe", usage, costUsd: costOf(catalog.price, usage), now: now() });
    } catch (e) {
      if (e instanceof ProviderError && e.code === USAGE_LIMIT_CODE) {
        setChatGPTLimit(db, chatGPTLimitMessage(), now());
        throw new HTTPException(429, { message: chatGPTLimitMessage() });
      }
      throw new HTTPException(502, { message: e instanceof ProviderError ? e.message : "Transcription failed" });
    }
    text = text.trim();
    if (!text) throw new HTTPException(502, { message: "The model returned no text" });
    setPageText(db, id, page, text, "ai");
    return c.json({ page, text, origin: "ai", confidence: null, needsCheck: false } satisfies DocumentPage);
  });

  app.post("/documents/:id/reextract", (c) => {
    const id = idParam(c.req.param("id"));
    const doc = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!doc) notFound("Document");
    db.update(documents).set({ textStatus: "pending" }).where(eq(documents.id, id)).run();
    void queue.enqueue(id);
    return c.json({ ok: true });
  });

  app.get("/search", (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q) return c.json([]);
    const courseId = optionalId(c.req.query("courseId"));
    const curriculum = c.req.query("curriculum");
    const conds: SQL[] = [];
    if (courseId)
      conds.push(
        or(
          eq(documents.courseId, courseId),
          sql`${documents.id} in (select document_id from document_course_links where course_id = ${courseId})`,
        )!,
      );
    if (curriculum === "sabis" || curriculum === "cambridge") conds.push(eq(courses.curriculum, curriculum));
    const docs = db
      .select({ id: documents.id, title: documents.title, kind: documents.kind, course: courses })
      .from(documents)
      .innerJoin(courses, eq(courses.id, documents.courseId))
      .where(conds.length ? and(...conds) : undefined)
      .all();
    const byId = new Map(docs.map((d) => [d.id, d]));
    const hits = searchChunks(db, q, { documentIds: docs.map((d) => d.id), limit: 30 });
    const out: SearchResult[] = hits.map((h) => {
      const d = byId.get(h.documentId)!;
      return {
        document: { id: d.id, title: d.title, kind: d.kind, course: courseRef(d.course) },
        page: h.page,
        snippet: h.snippet,
      };
    });
    return c.json(out);
  });
}
