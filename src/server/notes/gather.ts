/**
 * Chapter-wide source gathering for revision notes.
 *
 * Instead of the top few keyword hits, this walks the whole chapter:
 * - the chapter's subsections (topics) and which are in or out of the next exam's scope,
 *   plus any the student excludes by hand ("not 2.3");
 * - the student's notebook / class notes and worksheets / solutions for each subsection,
 *   searched per subsection and taken first (they decide exam relevance);
 * - the student's textbook pages for each subsection (e-book pages located by the book's own
 *   section headings; verified pages only, unverified ones are reported, never used);
 * - open mistakes in the chapter (for weakness review).
 * Everything stays on this Mac until the student sends the request to their AI provider.
 */
import { and, asc, eq, gte, inArray, or, sql } from "drizzle-orm";
import type { RetrievedSource } from "../../shared/api";
import type { NoteCoverageItem, NoteMode } from "../../shared/notes";
import type { DB } from "../db/client";
import { chapters, courses, documentPages, documents, examTopics, exams, mistakes, topics } from "../db/schema";
import { searchChunks } from "../materials/store";

export interface GatheredTopic {
  id: number | null;
  title: string;
  number: string;
  excluded: boolean;
  excludedWhy: string;
}

export type SourceKind = "textbook" | "notebook" | "worksheet";

export interface GatheredSources {
  chapterTitle: string;
  topics: GatheredTopic[];
  sources: RetrievedSource[];
  texts: string[];
  /** Material kind for each source (same order). */
  kinds: SourceKind[];
  /** Which topic each source belongs to (index into topics, -1 = the chapter as a whole, END = its exercises). */
  topicOf: number[];
  coverage: NoteCoverageItem[];
  mistakes: { topic: string; summary: string; detail: string }[];
  exam: { title: string; date: string } | null;
  /** Characters of excerpt text included. */
  chars: number;
}

/** Character budget for excerpts by mode (roughly 4 characters per token). */
export const NOTE_BUDGET: Record<NoteMode, number> = { full: 60_000, last_minute: 36_000, formula_sheet: 40_000, weakness: 36_000 };
const PAGE_CAP = 2400;
/** Topic index used for a chapter's end matter (summary, exercises): question types for the whole chapter. */
export const END = -2;
const END_MATTER = /(^|\n)\s*(chapter\s+summary|chapter\s+review|summary|exercises|conceptual\s+questions|problems|multiple[- ]choice|review\s+questions)\b/i;
const NOTEBOOK_KINDS = new Set(["notes", "notebook_scan", "slides", "exam_recollection"]);
const WORKSHEET_KINDS = new Set(["worksheet", "worked_solution", "homework", "question_image", "textbook", "other"]);

export const sectionNo = (title: string) => /\((\d+(?:\.\d+)+)\)\s*$/.exec(title)?.[1] ?? /^(\d+(?:\.\d+)+)\s/.exec(title)?.[1] ?? "";
export const bareTitle = (title: string) => title.replace(/\s*\(\d+(?:\.\d+)+\)\s*$/, "").replace(/^\d+(?:\.\d+)+\s+/, "").trim();

/** "Modern Physics · Ch 2 Photons…" → { book: "modern physics", chapter: 2 }. */
export function chapterRef(title: string): { book: string; chapter: number | null } {
  const m = /^(.*?)\s*·\s*Ch(?:apter)?\s*(\d+)/i.exec(title) ?? /^(.*?)\bCh(?:apter)?\.?\s*(\d+)/i.exec(title);
  return m ? { book: m[1]!.trim().toLowerCase(), chapter: Number(m[2]) } : { book: "", chapter: null };
}

/** Exclusions written in the focus box: "not 2.3", "skip Atomic Spectra and 2.5". */
const STOP = new Set(["the", "and", "with", "from", "into", "their", "other", "some", "more", "most", "important", "basic", "basics", "introduction", "general", "further", "using", "about", "that", "this", "between"]);

/**
 * A searched notebook/worksheet page counts for a subsection only if it contains most of the
 * subsection's key terms (word stems), not just one common word ("demand", "price").
 */
export function relevant(topicTitle: string, text: string): boolean {
  const stems = [...new Set(bareTitle(topicTitle).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.slice(0, 5)))];
  if (!stems.length) return true;
  const t = text.toLowerCase();
  const hits = stems.filter((s) => t.includes(s)).length;
  // Short titles are specific: every key term must appear. Long titles: at least half.
  return hits >= (stems.length <= 3 ? stems.length : Math.ceil(stems.length / 2));
}

export function parseExclusions(focus: string): string[] {
  const m = /\b(?:not|no|skip|exclude|excluding|without|except)\b\s*:?\s*(.+)$/i.exec(focus);
  if (!m) return [];
  return m[1]!
    .split(/,|;|\band\b/)
    .map((s) => s.trim().replace(/^(?:not|no|skip|exclude|without|except)\s+/i, "").replace(/[.]$/, ""))
    .filter((s) => s.length >= 2)
    .slice(0, 12);
}

export function gatherChapter(
  db: DB,
  input: { courseId: number; chapterId: number; topicId?: number | null; mode: NoteMode; exclude?: string[]; today: string },
): GatheredSources {
  const chapter = db.select().from(chapters).where(eq(chapters.id, input.chapterId)).get()!;
  const allTopics = db.select().from(topics).where(eq(topics.chapterId, chapter.id)).orderBy(asc(topics.position)).all();
  const chapterTopicIds = allTopics.map((t) => t.id);
  const topicRows = input.topicId ? allTopics.filter((t) => t.id === input.topicId) : allTopics;

  // Exam scope: the next exam of this course that names topics from this chapter.
  let exam: { title: string; date: string } | null = null;
  let inScope: Set<number> | null = null;
  for (const e of db
    .select({ id: exams.id, title: exams.title, date: exams.date })
    .from(exams)
    .where(and(eq(exams.courseId, input.courseId), gte(exams.date, input.today)))
    .orderBy(asc(exams.date))
    .all()) {
    const ids = db.select({ t: examTopics.topicId }).from(examTopics).where(eq(examTopics.examId, e.id)).all().map((r) => r.t);
    if (ids.some((id) => chapterTopicIds.includes(id))) {
      exam = { title: e.title, date: e.date };
      inScope = new Set(ids);
      break;
    }
  }
  const manual = (input.exclude ?? []).map((s) => s.toLowerCase().trim());
  const topicsOut: GatheredTopic[] = topicRows.map((t) => {
    const number = sectionNo(t.title);
    const name = bareTitle(t.title).toLowerCase();
    const byHand = manual.find((x) => (number && x.replace(/^(section|§)\s*/, "") === number) || (x.length > 3 && name.includes(x)));
    const notInExam = Boolean(inScope && !inScope.has(t.id));
    return {
      id: t.id,
      title: t.title,
      number,
      excluded: Boolean(byHand) || notInExam,
      excludedWhy: byHand ? "you excluded it" : notInExam ? `not in the scope of ${exam!.title}` : "",
    };
  });

  // The course's documents (and any linked to it from another course).
  const docs = db
    .select({
      id: documents.id,
      title: documents.title,
      kind: documents.kind,
      pageCount: documents.pageCount,
      ebookKey: documents.ebookKey,
      chapterId: documents.chapterId,
      topicId: documents.topicId,
      courseId: documents.courseId,
      courseName: courses.name,
      courseCode: courses.code,
      curriculum: courses.curriculum,
    })
    .from(documents)
    .innerJoin(courses, eq(courses.id, documents.courseId))
    .where(or(eq(documents.courseId, input.courseId), sql`${documents.id} in (select document_id from document_course_links where course_id = ${input.courseId})`))
    .all();
  const docById = new Map(docs.map((d) => [d.id, d]));

  const sources: RetrievedSource[] = [];
  const texts: string[] = [];
  const kinds: SourceKind[] = [];
  const topicOf: number[] = [];
  let chars = 0;
  const budget = NOTE_BUDGET[input.mode];
  const used = new Set<string>();
  const add = (docId: number, page: number, text: string, kind: SourceKind, ti: number, meta: Partial<RetrievedSource> = {}) => {
    const key = `${docId}:${page}`;
    const t = text.trim();
    const size = Math.min(t.length, PAGE_CAP);
    if (!t || used.has(key) || chars + size > budget) return false;
    used.add(key);
    const d = docById.get(docId)!;
    sources.push({
      n: sources.length + 1,
      documentId: docId,
      title: d.title,
      page,
      pageCount: d.pageCount,
      snippet: t.slice(0, 200),
      ...(d.courseId !== input.courseId ? { fromCourse: { name: d.courseName, code: d.courseCode, curriculum: d.curriculum } } : {}),
      ...meta,
    });
    texts.push(t.slice(0, PAGE_CAP));
    kinds.push(kind);
    topicOf.push(ti);
    chars += size;
    return true;
  };

  const coverage: NoteCoverageItem[] = topicsOut.map((t) => ({
    topicId: t.id,
    title: t.title,
    number: t.number,
    excluded: t.excluded,
    textbook: 0,
    notebook: 0,
    worksheet: 0,
    pages: [],
    unverifiedPages: [],
    openMistakes: 0,
  }));
  const active = topicsOut.filter((t) => !t.excluded).length || 1;
  const pageText = (docId: number, page: number) =>
    db
      .select({ text: documentPages.text, confidence: documentPages.confidence })
      .from(documentPages)
      .where(and(eq(documentPages.documentId, docId), eq(documentPages.page, page)))
      .get();

  // --- 1. Notebook / class notes first, then worksheets and solutions: per subsection.
  // PDF textbooks with chapter/section tags are read by chapter (below), not searched as worksheets.
  const structuredTextbooks = docs.filter(
    (d) => !d.ebookKey && d.kind === "textbook" && db.select({ n: sql<number>`count(*)` }).from(documentPages).where(and(eq(documentPages.documentId, d.id), sql`${documentPages.section} like 'Chapter %'`)).get()!.n > 0,
  );
  const structuredIds = new Set(structuredTextbooks.map((d) => d.id));
  const otherDocs = docs.filter((d) => !d.ebookKey && !structuredIds.has(d.id));
  const notebookIds = otherDocs.filter((d) => NOTEBOOK_KINDS.has(d.kind)).map((d) => d.id);
  const worksheetIds = otherDocs.filter((d) => WORKSHEET_KINDS.has(d.kind)).map((d) => d.id);
  const caps = { notebook: Math.floor((budget * 0.3) / active), worksheet: Math.floor((budget * 0.15) / active) };
  topicsOut.forEach((t, ti) => {
    if (t.excluded) return;
    const q = `${bareTitle(t.title)}`.trim();
    for (const [ids, kind] of [
      [notebookIds, "notebook"],
      [worksheetIds, "worksheet"],
    ] as const) {
      let got = 0;
      for (const hit of searchChunks(db, q, { documentIds: ids, limit: 12 })) {
        if (got >= caps[kind]) break;
        const p = pageText(hit.documentId, hit.page);
        if (!p || !relevant(t.title, p.text)) continue;
        const machineRead = (p.confidence ?? 1) < 0.95 && docById.get(hit.documentId)?.kind === "notebook_scan";
        if (add(hit.documentId, hit.page, p.text, kind, ti, machineRead ? { machineRead: true } : {})) {
          got += Math.min(p.text.length, PAGE_CAP);
          coverage[ti]![kind]++;
        }
      }
    }
  });
  // Documents filed directly under this chapter or its topics.
  for (const d of otherDocs.filter((d) => d.chapterId === chapter.id || (d.topicId !== null && chapterTopicIds.includes(d.topicId)))) {
    const ti = d.topicId ? topicsOut.findIndex((t) => t.id === d.topicId) : -1;
    if (ti >= 0 && topicsOut[ti]!.excluded) continue;
    const kind: SourceKind = NOTEBOOK_KINDS.has(d.kind) ? "notebook" : "worksheet";
    for (const p of db.select({ page: documentPages.page, text: documentPages.text }).from(documentPages).where(eq(documentPages.documentId, d.id)).orderBy(asc(documentPages.page)).all())
      if (add(d.id, p.page, p.text, kind, ti) && ti >= 0) coverage[ti]![kind]++;
  }

  // --- 2. Textbook pages, located by the book's own section headings ("2.1" starting a line).
  const ref = chapterRef(chapter.title);
  type TPage = { docId: number; page: number; label: string; section: string; text: string; ok: boolean; ti: number };
  const textbookPages: TPage[] = [];
  if (ref.chapter !== null) {
    for (const eb of docs.filter((d) => d.ebookKey)) {
      const t = eb.title.toLowerCase();
      if (ref.book && !t.includes(ref.book) && !ref.book.split(/\s+/).every((w) => t.includes(w))) continue;
      const rows = db
        .select({ page: documentPages.page, label: documentPages.label, section: documentPages.section, text: documentPages.text, confidence: documentPages.confidence })
        .from(documentPages)
        .where(eq(documentPages.documentId, eb.id))
        .orderBy(asc(documentPages.page))
        .all()
        .filter((r) => new RegExp(`\\bchapter\\s*${ref.chapter}\\b`, "i").test(r.section ?? ""));
      const starts = topicsOut.map((tp) => (tp.number ? rows.findIndex((r) => new RegExp(`(^|\\n)\\s*${tp.number.replace(/\./g, "\\.")}\\s`).test(r.text)) : -1));
      // The chapter's end matter (summary, exercises, review questions) follows the last subsection.
      const lastStart = Math.max(-1, ...starts);
      const endStart = rows.findIndex((r, k) => k > lastStart && END_MATTER.test(r.text.slice(0, 400)));
      rows.forEach((r, k) => {
        let ti = -1;
        for (let j = 0; j < starts.length; j++) if (starts[j]! >= 0 && starts[j]! <= k && (ti < 0 || starts[j]! >= starts[ti]!)) ti = j;
        if (endStart >= 0 && k >= endStart) ti = END;
        textbookPages.push({ docId: eb.id, page: r.page, label: r.label || String(r.page), section: r.section ?? "", text: r.text, ok: (r.confidence ?? 1) >= 0.6, ti });
      });
    }
  }
  // PDF textbooks whose pages carry "Chapter N · Title › Section" from their bookmarks.
  if (ref.chapter !== null) {
    for (const d of structuredTextbooks) {
      const t = d.title.toLowerCase();
      if (ref.book && !t.includes(ref.book) && !ref.book.split(/\s+/).every((w) => t.includes(w))) continue;
      const rows = db
        .select({ page: documentPages.page, label: documentPages.label, section: documentPages.section, text: documentPages.text, confidence: documentPages.confidence })
        .from(documentPages)
        .where(and(eq(documentPages.documentId, d.id), sql`${documentPages.section} like ${`Chapter ${ref.chapter} · %`}`))
        .orderBy(asc(documentPages.page))
        .all();
      const names = topicsOut.map((tp) => bareTitle(tp.title).toLowerCase());
      for (const r of rows) {
        const sec = (r.section.split(" › ")[1] ?? "").toLowerCase();
        const ti = sec === "summary & problems" ? END : names.indexOf(sec);
        textbookPages.push({ docId: d.id, page: r.page, label: r.label || String(r.page), section: r.section, text: r.text, ok: (r.confidence ?? 1) >= 0.6, ti });
      }
    }
  }
  const queues = new Map<number, TPage[]>();
  for (const p of textbookPages) {
    if (p.ti >= 0 && topicsOut[p.ti]!.excluded) continue;
    if (p.ti >= 0) {
      coverage[p.ti]!.pages.push(p.label);
      if (!p.ok) coverage[p.ti]!.unverifiedPages.push(p.label);
    }
    if (!p.ok || !p.text.trim()) continue;
    if (!queues.has(p.ti)) queues.set(p.ti, []);
    queues.get(p.ti)!.push(p);
  }
  // End matter: a few pages of the chapter's own exercises show the question types.
  const endPages = queues.get(END) ?? [];
  queues.delete(END);
  let endChars = 0;
  for (const p of endPages) {
    if (endChars > budget * 0.1) break;
    if (add(p.docId, p.page, p.text, "worksheet", END, { pageLabel: p.label, section: p.section || undefined })) endChars += Math.min(p.text.length, PAGE_CAP);
  }
  // Round-robin across subsections so a long first subsection can't use up the budget.
  const order = [...queues.keys()].sort((a, b) => a - b);
  let progress = true;
  while (progress && budget - chars > 600) {
    progress = false;
    for (const ti of order) {
      const p = queues.get(ti)!.shift();
      if (!p) continue;
      progress = true;
      if (add(p.docId, p.page, p.text, "textbook", ti, { pageLabel: p.label, section: p.section || undefined }) && ti >= 0) coverage[ti]!.textbook++;
    }
  }

  // --- 3. Open mistakes in this chapter.
  const ms = chapterTopicIds.length
    ? db
        .select({ topicId: mistakes.topicId, summary: mistakes.summary, detail: mistakes.detail })
        .from(mistakes)
        .where(and(eq(mistakes.courseId, input.courseId), eq(mistakes.status, "open"), inArray(mistakes.topicId, chapterTopicIds)))
        .limit(40)
        .all()
    : [];
  for (const m of ms) {
    const ti = topicsOut.findIndex((t) => t.id === m.topicId);
    if (ti >= 0) coverage[ti]!.openMistakes++;
  }

  return {
    chapterTitle: chapter.title,
    topics: topicsOut,
    sources,
    texts,
    kinds,
    topicOf,
    coverage,
    mistakes: ms.map((m) => ({ topic: topicsOut.find((t) => t.id === m.topicId)?.title ?? "", summary: m.summary, detail: m.detail.slice(0, 400) })),
    exam,
    chars,
  };
}
