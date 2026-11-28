/**
 * SABIS e-book capture (the student's own e-books, used with their SABIS administrator's
 * permission, kept private on this Mac).
 *
 * The SABIS® E-books viewer renders each page in the student's signed-in browser. A small
 * capture script running in that viewer tab reads each rendered page (text with positions →
 * reconstructed text; the page's background image) and posts it here. StudyOS stores it as a
 * private Library document with the book's original page labels and chapter/section, then
 * indexes it for search and tutor retrieval. Nothing is sent to any AI service by this step.
 *
 * Safety: capture routes accept requests only from https://master-cms.sabis.net (CORS +
 * Private Network Access), only with a one-time session token created locally, and only while
 * that session is open. The token can only be created from this Mac (no foreign Origin).
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { DB } from "../db/client";
import { courses, documentPages, documents } from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import { refreshTextStatus, reindexDocument } from "../materials/store";
import { logActivity } from "../services";

export const SABIS_ORIGIN = "https://master-cms.sabis.net";
const SESSION_MS = 3 * 60 * 60 * 1000;

const token = z.string().min(16).max(100);
const bookSchema = z.object({
  token,
  ebookId: z.string().regex(/^[0-9A-Za-z-]{3,40}$/),
  version: z.string().regex(/^[0-9A-Za-z.]{1,10}$/),
  title: z.string().trim().min(1).max(300),
  subject: z.string().trim().max(60).default(""),
  courseId: z.number().int().positive(),
});
const pageSchema = z.object({
  token,
  documentId: z.number().int().positive(),
  /** Position in the viewer's reading order (1-based). */
  seq: z.number().int().min(1).max(5000),
  /** Page number printed in the book, e.g. "71" or "902". */
  label: z.string().trim().max(20).default(""),
  section: z.string().trim().max(200).default(""),
  text: z.string().max(200_000),
  /** 0–1: how reliably the maths could be reconstructed from the layout. */
  confidence: z.number().min(0).max(1),
  /** JPEG of the page's background layer (diagrams, fraction bars, boxes), base64. */
  imageBase64: z.string().max(6_000_000).optional(),
  /** Original page HTML (text spans over the background), for viewing the page exactly as published. */
  html: z.string().max(3_000_000).optional(),
  /** The page's own <style> (text scale and image positions); without it the original layout is wrong. */
  style: z.string().max(200_000).optional(),
  /** Rows of stacked maths (fractions, limits) that couldn't be rebuilt into one line. */
  stacked: z.number().int().min(0).max(10_000).optional(),
  fractions: z.number().int().min(0).max(10_000).optional(),
});
const finishSchema = z.object({ token, documentId: z.number().int().positive() });
const importSchema = z.object({
  format: z.enum(["studyos-ebook-capture-1", "studyos-ebook-capture-2"]),
  ebookId: bookSchema.shape.ebookId,
  version: bookSchema.shape.version,
  title: bookSchema.shape.title,
  subject: bookSchema.shape.subject,
  courseId: bookSchema.shape.courseId,
  pages: z.array(pageSchema.omit({ token: true, documentId: true })).min(1).max(5000),
});

export const ebookKeyOf = (ebookId: string, version: string) => `${ebookId}@${version}`;

function pageImagePath(dataDir: string, documentId: number, seq: number) {
  return join(dataDir, "ebooks", String(documentId), `${seq}.jpg`);
}

export function registerEbookRoutes(app: Hono, ctx: RouteContext) {
  const { db, dataDir, now } = ctx;
  let session: { token: string; expires: number } | null = null;

  const cors = (c: Context) => {
    if (c.req.header("origin") === SABIS_ORIGIN) {
      c.header("Access-Control-Allow-Origin", SABIS_ORIGIN);
      c.header("Vary", "Origin");
    }
  };
  const checkToken = (t: string) => {
    if (!session || session.expires < Date.now() || t !== session.token)
      throw new HTTPException(403, { message: "No open capture session. Start one in StudyOS first." });
  };
  /** Upsert one page by reading-order position (re-capturing never duplicates). */
  function storePage(documentId: number, p: Omit<z.infer<typeof pageSchema>, "token" | "documentId">, ebookKey = "") {
    const decoded = decodeGlyphTokens(p.text, glyphMap(dataDir, ebookKey));
    // Confidence: any symbol we can't identify → keep out of AI answers; many unrebuilt stacked rows → maths flattened.
    let confidence = decoded.hadTokens || p.stacked !== undefined
      ? decoded.unresolved > 0 ? 0.3 : (p.stacked ?? 0) > 3 ? 0.5 : 0.95
      : p.confidence;
    // A capture can only lower confidence (raw, not-yet-rebuilt pages arrive at 0.3), never raise it.
    if (p.confidence !== undefined && confidence !== null && confidence !== undefined) confidence = Math.min(confidence, p.confidence);
    const issues = notationIssues(readAudit(dataDir, documentId)[String(p.seq)], decoded.text);
    if (issues.length) confidence = Math.min(confidence ?? 1, 0.5);
    const values = {
      text: decoded.text,
      origin: "ebook" as const,
      confidence,
      label: p.label,
      section: p.section,
      updatedAt: now().toISOString(),
    };
    db.insert(documentPages)
      .values({ documentId, page: p.seq, ...values })
      .onConflictDoUpdate({ target: [documentPages.documentId, documentPages.page], set: values })
      .run();
    mkdirSync(join(dataDir, "ebooks", String(documentId)), { recursive: true });
    if (p.imageBase64) writeFileSync(pageImagePath(dataDir, documentId, p.seq), Buffer.from(p.imageBase64, "base64"));
    if (p.html) {
      // Keep the page's own layout rules with its markup (a style block can't close itself early).
      const style = p.style ? `<style>${p.style.replace(/<\/?style/gi, "")}</style>` : "";
      writeFileSync(join(dataDir, "ebooks", String(documentId), `${p.seq}.html`), style + p.html);
    }
  }
  /** Find or create the one document for an e-book (ID + version). */
  function bookDocument(b: { ebookId: string; version: string; title: string; courseId: number }) {
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, b.courseId)).get()) notFound("Course");
    const key = ebookKeyOf(b.ebookId, b.version);
    const existing = db.select().from(documents).where(eq(documents.ebookKey, key)).get();
    if (existing) return existing;
    const [d] = db
      .insert(documents)
      .values({
        courseId: b.courseId,
        title: b.title,
        kind: "textbook",
        source: `SABIS® E-books (e-book ${b.ebookId}, v${b.version}; private copy, used with permission)`,
        originalName: `${b.ebookId} v${b.version}`,
        mime: "text/x-sabis-ebook",
        size: 0,
        ebookKey: key,
        textStatus: "pending",
        createdAt: now().toISOString(),
      })
      .returning()
      .all();
    logActivity(db, "document_added", { courseId: b.courseId, data: { title: b.title, source: "sabis-ebook" } });
    return d!;
  }
  function finish(documentId: number) {
    const stats = ebookStats(db, documentId);
    db.update(documents).set({ pageCount: stats.pages, textStatus: "extracted", textError: "" }).where(eq(documents.id, documentId)).run();
    reindexDocument(db, documentId);
    refreshTextStatus(db, documentId);
    // Books have blank pages (end of chapters): only call it unreadable if most pages have no text.
    if (stats.pages && stats.emptyPages.length < stats.pages / 2)
      db.update(documents).set({ textStatus: "extracted" }).where(eq(documents.id, documentId)).run();
    return stats;
  }

  const ebookDoc = (id: number) => {
    const d = db.select().from(documents).where(eq(documents.id, id)).get();
    if (!d || !d.ebookKey) throw new HTTPException(404, { message: "E-book document not found" });
    return d;
  };

  // Preflight for the capture script (CORS + Chrome Private Network Access).
  app.options("/ebooks/capture/*", (c) => {
    if (c.req.header("origin") !== SABIS_ORIGIN) return c.body(null, 403);
    c.header("Access-Control-Allow-Origin", SABIS_ORIGIN);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "Content-Type");
    c.header("Access-Control-Allow-Private-Network", "true");
    c.header("Access-Control-Max-Age", "600");
    c.header("Vary", "Origin");
    return c.body(null, 204);
  });

  /** Open a capture session (only from this Mac: requests carrying a foreign Origin are refused). */
  app.post("/ebooks/session", (c) => {
    const origin = c.req.header("origin");
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))
      throw new HTTPException(403, { message: "Capture sessions can only be started from StudyOS" });
    session = { token: randomBytes(24).toString("hex"), expires: Date.now() + SESSION_MS };
    return c.json({ token: session.token, expiresAt: new Date(session.expires).toISOString() }, 201);
  });
  app.delete("/ebooks/session", (c) => {
    session = null;
    return c.body(null, 204);
  });

  /** Register (or resume) a book. The same e-book ID + version always maps to one document. */
  app.post("/ebooks/capture/book", async (c) => {
    cors(c);
    const input = await body(c.req, bookSchema);
    checkToken(input.token);
    const d = bookDocument(input);
    const have = db
      .select({ seq: documentPages.page })
      .from(documentPages)
      .where(eq(documentPages.documentId, d.id))
      .all()
      .map((r) => r.seq);
    return c.json({ documentId: d.id, capturedSeqs: have });
  });

  /** Store one page (upsert by reading-order position, so re-capturing never duplicates). */
  app.post("/ebooks/capture/page", async (c) => {
    cors(c);
    const input = await body(c.req, pageSchema);
    checkToken(input.token);
    ebookDoc(input.documentId);
    storePage(input.documentId, input, ebookDoc(input.documentId).ebookKey);
    return c.json({ ok: true, seq: input.seq });
  });

  /** Finish: index for search/tutor and report completeness. */
  app.post("/ebooks/capture/finish", async (c) => {
    cors(c);
    const input = await body(c.req, finishSchema);
    checkToken(input.token);
    return c.json(finish(ebookDoc(input.documentId).id));
  });

  /** Import a capture file made by the (private) capture script in "download" mode (only from this Mac). */
  app.post("/ebooks/import", async (c) => {
    const origin = c.req.header("origin");
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))
      throw new HTTPException(403, { message: "E-book captures can only be imported from this Mac" });
    const file = await body(c.req, importSchema);
    const d = bookDocument(file);
    for (const p of file.pages) storePage(d.id, p, d.ebookKey);
    return c.json({ documentId: d.id, ...finish(d.id) });
  });

  /**
   * Notation drawn only in the page image (root signs, bars over symbols, drawn minus signs, fraction
   * bars), measured in the original-page view by scripts/ebook-image-audit.js. Pages where it isn't
   * reflected in the extracted text are capped below the AI threshold. Kept with the book, so a
   * re-import applies it again. Only ever lowers confidence.
   */
  app.post("/ebooks/:id/audit", async (c) => {
    const origin = c.req.header("origin");
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))
      throw new HTTPException(403, { message: "Audits can only be saved from this Mac" });
    const d = ebookDoc(idParam(c.req.param("id")));
    const input = await body(c.req, z.object({ pages: z.record(z.string().regex(/^\d+$/), auditEntrySchema) }));
    const audit = { ...readAudit(dataDir, d.id), ...input.pages };
    mkdirSync(join(dataDir, "ebooks", String(d.id)), { recursive: true });
    writeFileSync(join(dataDir, "ebooks", String(d.id), "audit.json"), JSON.stringify(audit));
    const flagged: { seq: number; label: string; issues: string[] }[] = [];
    for (const row of db
      .select({ seq: documentPages.page, label: documentPages.label, text: documentPages.text, confidence: documentPages.confidence })
      .from(documentPages)
      .where(eq(documentPages.documentId, d.id))
      .all()) {
      const issues = notationIssues(audit[String(row.seq)], row.text);
      if (!issues.length) continue;
      flagged.push({ seq: row.seq, label: row.label, issues });
      if ((row.confidence ?? 1) > 0.5)
        db.update(documentPages).set({ confidence: 0.5 }).where(and(eq(documentPages.documentId, d.id), eq(documentPages.page, row.seq))).run();
    }
    return c.json({ audited: Object.keys(input.pages).length, flagged });
  });

  /**
   * Evidence-based re-extraction (scripts/ebook-reextract.js, run in the original-page view): fractions
   * only where the page image has a bar, roots only where it has a root sign. Replaces the page text;
   * pages with notation that still couldn't be placed, or unknown symbols, stay out of AI answers.
   */
  app.post("/ebooks/:id/reextract", async (c) => {
    const origin = c.req.header("origin");
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))
      throw new HTTPException(403, { message: "Re-extraction can only be saved from this Mac" });
    const d = ebookDoc(idParam(c.req.param("id")));
    const input = await body(
      c.req,
      z.object({
        pages: z
          .array(
            z.object({
              seq: z.number().int().min(1),
              text: z.string().max(200_000),
              issues: z.record(z.string().max(40), z.number().int().min(0)),
            }),
          )
          .max(5000),
      }),
    );
    const map = glyphMap(dataDir, d.ebookKey ?? "");
    const flagged: { seq: number; label: string; why: string[] }[] = [];
    let verified = 0;
    for (const p of input.pages) {
      const row = db
        .select({ label: documentPages.label })
        .from(documentPages)
        .where(and(eq(documentPages.documentId, d.id), eq(documentPages.page, p.seq)))
        .get();
      if (!row) continue;
      const decoded = decodeGlyphTokens(p.text, map);
      const why = Object.entries(p.issues).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`);
      if (decoded.unresolved) why.push(`unknown symbols: ${decoded.unresolved}`);
      // Large brackets/integrals built from stacked pieces spread over several text lines.
      const pieces = (decoded.text.match(/[⎛⎜⎝⎞⎟⎠⎡⎢⎣⎤⎥⎦⎧⎨⎩⎫⎬⎭⌠⎮⌡]/g) || []).length;
      if (pieces) why.push(`stretched brackets: ${pieces}`);
      const confidence = decoded.unresolved ? 0.3 : why.length ? 0.5 : 0.95;
      if (why.length) flagged.push({ seq: p.seq, label: row.label, why });
      else verified++;
      db.update(documentPages)
        .set({ text: decoded.text, confidence, updatedAt: now().toISOString() })
        .where(and(eq(documentPages.documentId, d.id), eq(documentPages.page, p.seq)))
        .run();
    }
    mkdirSync(join(dataDir, "ebooks", String(d.id)), { recursive: true });
    writeFileSync(join(dataDir, "ebooks", String(d.id), "reextract.json"), JSON.stringify({ at: now().toISOString(), flagged }));
    reindexDocument(db, d.id);
    return c.json({ pages: input.pages.length, verified, flagged });
  });

  /** The book's verified symbol map (shape-identified private-use glyphs), for the re-extraction pass. */
  app.get("/ebooks/:id/glyphs", (c) => {
    const d = ebookDoc(idParam(c.req.param("id")));
    return c.json({ map: glyphMap(dataDir, d.ebookKey ?? "") });
  });

  /** Completeness report for an e-book document. */
  app.get("/ebooks/:id/stats", (c) => c.json(ebookStats(db, ebookDoc(idParam(c.req.param("id"))).id)));

  /**
   * The page exactly as published: its original HTML with the book's own fonts and styles (copied to
   * data/ebooks/assets/<ebook key>/) and its background image. Sandboxed: no scripts run.
   */
  app.get("/ebooks/:id/pages/:seq/view", (c) => {
    const d = ebookDoc(idParam(c.req.param("id")));
    const seq = idParam(c.req.param("seq"));
    const path = join(dataDir, "ebooks", String(d.id), `${seq}.html`);
    if (!existsSync(path)) notFound("Original page");
    const assets = `/api/ebooks/assets/${encodeURIComponent(d.ebookKey)}`;
    const body = readFileSync(path, "utf8")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/src="(?:[^"]*\/)?images\/[^"]*"/g, `src="/api/ebooks/${d.id}/pages/${seq}/image"`);
    c.header("Content-Security-Policy", "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'");
    return c.html(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${assets}/FontSrc.css"><link rel="stylesheet" href="${assets}/Styles.css"><style>body{margin:0;background:#fff}</style></head><body>${body}</body></html>`);
  });
  /** The book's fonts and stylesheet for the original-page view (only files that exist in the book's asset folder). */
  app.get("/ebooks/assets/:key/:file", (c) => {
    const key = c.req.param("key");
    const file = c.req.param("file");
    if (!/^[0-9A-Za-z.@-]+$/.test(key) || !/^[0-9A-Za-z._-]+\.(css|otf|woff2?)$/.test(file)) notFound("Asset");
    const sub = file.endsWith(".css") ? file : join("fonts", file);
    const path = join(dataDir, "ebooks", "assets", key, sub);
    if (!existsSync(path)) notFound("Asset");
    c.header("Content-Type", file.endsWith(".css") ? "text/css" : "font/otf");
    c.header("Cache-Control", "private, max-age=86400");
    const raw = readFileSync(path);
    // FontSrc.css points at ../fonts/x.otf: serve them from this route.
    if (file === "FontSrc.css") return c.body(raw.toString("utf8").replace(/url\(\.\.\/fonts\//g, "url("));
    return c.body(new Uint8Array(raw));
  });

  /** The page's background image (diagrams, fraction bars, tables) for viewing in StudyOS. */
  app.get("/ebooks/:id/pages/:seq/image", (c) => {
    const id = ebookDoc(idParam(c.req.param("id"))).id;
    const path = pageImagePath(dataDir, id, idParam(c.req.param("seq")));
    if (!existsSync(path)) notFound("Page image");
    c.header("Content-Type", "image/jpeg");
    c.header("Cache-Control", "private, max-age=3600");
    return c.body(readFileSync(path));
  });
}

const auditEntrySchema = z.object({
  radicals: z.number().int().min(0),
  overlines: z.number().int().min(0),
  inlineRules: z.number().int().min(0),
  fractionBars: z.number().int().min(0),
});
type AuditEntry = z.infer<typeof auditEntrySchema>;

export function readAudit(dataDir: string, documentId: number): Record<string, AuditEntry> {
  const path = join(dataDir, "ebooks", String(documentId), "audit.json");
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, AuditEntry>) : {};
  } catch {
    return {};
  }
}

/** What the page image shows that the extracted text doesn't (empty = nothing missing). */
export function notationIssues(a: AuditEntry | undefined, text: string): string[] {
  if (!a) return [];
  const out: string[] = [];
  if (a.radicals && !text.includes("√")) out.push(`${a.radicals} root sign(s) drawn in the page image`);
  if (a.overlines) out.push(`${a.overlines} bar(s) over symbols drawn in the page image`);
  if (a.inlineRules) out.push(`${a.inlineRules} sign(s) or dash(es) drawn in the page image`);
  const rebuilt = (text.match(/\)\/\(/g) || []).length;
  if (a.fractionBars > rebuilt) out.push(`${a.fractionBars - rebuilt} fraction bar(s) not matched by a rebuilt fraction`);
  return out;
}

export interface EbookStats {
  pages: number;
  emptyPages: number[];
  /** Pages whose maths couldn't be reconstructed reliably from the layout (check against the page). */
  flaggedPages: { seq: number; label: string; confidence: number }[];
  sections: { section: string; pages: number; firstLabel: string }[];
  /** Gaps in the reading order (pages never captured). */
  missingSeqs: number[];
  /** Printed page numbers absent from an otherwise continuous run (a page the capture skipped). */
  missingLabels: string[];
  /** Printed page numbers stored more than once (a page captured twice under different positions). */
  duplicateLabels: string[];
}

export function ebookStats(db: DB, documentId: number): EbookStats {
  const rows = db
    .select({
      seq: documentPages.page,
      label: documentPages.label,
      section: documentPages.section,
      text: documentPages.text,
      confidence: documentPages.confidence,
    })
    .from(documentPages)
    .where(eq(documentPages.documentId, documentId))
    .orderBy(documentPages.page)
    .all();
  const max = rows.length ? rows[rows.length - 1]!.seq : 0;
  const have = new Set(rows.map((r) => r.seq));
  const sections = new Map<string, { pages: number; firstLabel: string }>();
  for (const r of rows) {
    const s = sections.get(r.section) ?? { pages: 0, firstLabel: r.label };
    s.pages++;
    sections.set(r.section, s);
  }
  return {
    pages: rows.length,
    emptyPages: rows.filter((r) => !r.text.trim()).map((r) => r.seq),
    flaggedPages: rows.filter((r) => (r.confidence ?? 1) < 0.6).map((r) => ({ seq: r.seq, label: r.label, confidence: r.confidence ?? 0 })),
    sections: [...sections].map(([section, v]) => ({ section, ...v })),
    missingSeqs: Array.from({ length: max }, (_, i) => i + 1).filter((n) => !have.has(n)),
    ...labelContinuity(rows.map((r) => r.label)),
  };
}

/**
 * Printed page numbers come in runs (901–906, 1–249, 1001–1096…). Inside a run every number should
 * appear once; a small hole means a skipped page. Large jumps start a new run and aren't holes.
 */
export function labelContinuity(labels: string[]) {
  const seen = new Map<string, number>();
  for (const l of labels) seen.set(l, (seen.get(l) ?? 0) + 1);
  const nums = [...new Set(labels.map(Number).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);
  const missingLabels: string[] = [];
  for (let i = 1; i < nums.length; i++) {
    const gap = nums[i]! - nums[i - 1]!;
    if (gap > 1 && gap < 10) for (let n = nums[i - 1]! + 1; n < nums[i]!; n++) missingLabels.push(String(n));
  }
  return { missingLabels, duplicateLabels: [...seen].filter(([l, n]) => l && n > 1).map(([l]) => l) };
}

/** Page labels, sections and origins for the pages of some documents. */
export function pageMeta(db: DB, documentIds: number[]) {
  const out = new Map<string, { label: string; section: string; origin: string; confidence: number | null }>();
  if (!documentIds.length) return out;
  for (const p of db
    .select({
      id: documentPages.documentId,
      page: documentPages.page,
      label: documentPages.label,
      section: documentPages.section,
      origin: documentPages.origin,
      confidence: documentPages.confidence,
    })
    .from(documentPages)
    .where(inArray(documentPages.documentId, documentIds))
    .all())
    out.set(`${p.id}:${p.page}`, { label: p.label, section: p.section, origin: p.origin, confidence: p.confidence });
  return out;
}

// ---------------------------------------------------------------- glyph decoding

/** Verified per-font symbol map for a book: data/ebooks/maps/<ebook key>.json → { map: { font: { CODE: char|null } } }. */
export function glyphMap(dataDir: string, ebookKey: string): Record<string, Record<string, string | null>> {
  if (!ebookKey) return {};
  const path = join(dataDir, "ebooks", "maps", `${ebookKey}.json`);
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { map?: Record<string, Record<string, string | null>> };
    const out: Record<string, Record<string, string | null>> = {};
    for (const [font, codes] of Object.entries(raw.map ?? {})) {
      const f = font.replace(/generic$/, "");
      out[f] = {};
      for (const [cp, ch] of Object.entries(codes)) out[f]![cp.replace(/^0x/i, "").toUpperCase()] = ch;
    }
    return out;
  } catch {
    return {};
  }
}

export const UNRESOLVED = "⟨?⟩";

/**
 * Replace ⟦font:CODE⟧ tokens with the verified symbol for that font. A token with no verified
 * symbol becomes ⟨?⟩ (counted): symbols are never guessed.
 */
export function decodeGlyphTokens(text: string, map: Record<string, Record<string, string | null>>) {
  let unresolved = 0;
  let hadTokens = false;
  const out = text.replace(/\u27E6([^:\u27E7]+):([0-9A-F]+)\u27E7/g, (_m, font: string, cp: string) => {
    hadTokens = true;
    const ch = map[font]?.[cp];
    if (ch === undefined || ch === null) {
      unresolved++;
      return UNRESOLVED;
    }
    return ch;
  });
  return { text: out, unresolved, hadTokens };
}
