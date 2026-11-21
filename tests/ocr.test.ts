/**
 * On-device text recognition for scanned pages. Uses a scripted OcrRunner
 * (no Swift, no Vision) so the pipeline is tested deterministically.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { DocumentInfo, DocumentPage } from "../src/shared/api";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { seedIfEmpty } from "../src/server/db/seed";
import type { OcrPage, OcrRunner } from "../src/server/materials/ocr";
import { formatSourcesBlock, retrieveSources } from "../src/server/tutor";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

let ocrCalls: { pages?: number[] }[];
const SCAN_TEXT: Record<number, OcrPage> = {
  1: { page: 1, text: "Mechanics Chapter 6\nAngular displacement is measured in radians\nOne revolution is two pi radians", confidence: 0.91, lines: 3 },
  2: { page: 2, text: "Ssinx cos x dx  u = cosx  du = -sinx dx  integration by substitution", confidence: 0.42, lines: 4 },
  3: { page: 3, text: "", confidence: 0, lines: 0 },
};
const fakeOcr: OcrRunner = {
  async run(_file, pages) {
    ocrCalls.push({ pages });
    return (pages ?? [1]).map((n) => SCAN_TEXT[n] ?? { page: n, text: "", confidence: 0, lines: 0 });
  },
};

let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDatabase>;

async function call<T>(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as T };
}

/** A PDF whose pages have no text layer (like a scan), except page 4. */
async function scannedPdf(pages: number) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage();
    if (i === 3) p.drawText("This page has a real text layer about circular motion and centripetal force.", { x: 40, y: 700, size: 12, font });
  }
  return doc.save();
}

async function uploadAndWait(name: string, bytes: Uint8Array) {
  const fd = new FormData();
  fd.set("courseId", "2");
  fd.set("kind", "notes");
  fd.append("file", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
  const res = await app.request("/api/documents", { method: "POST", body: fd });
  const [doc] = (await res.json()) as DocumentInfo[];
  await app.queue.idle();
  return (await call<DocumentInfo>("GET", `/documents/${doc!.id}`)).data;
}

beforeEach(() => {
  ocrCalls = [];
  const dataDir = mkdtempSync(join(tmpdir(), "studyos-ocr-"));
  dirs.push(dataDir);
  db = openDatabase(":memory:");
  seedIfEmpty(db);
  app = createApp({ db, dataDir, ocr: fakeOcr });
});

describe("on-device text recognition", () => {
  it("reads only pages without text, records confidence and flags unreliable pages", async () => {
    const doc = await uploadAndWait("Physics Mechanics - Class Notes - 30 pages.pdf", await scannedPdf(4));
    expect(doc.title).toBe("Physics Mechanics - Class Notes - 30 pages"); // hyphens kept
    expect(ocrCalls).toEqual([{ pages: [1, 2, 3] }]); // page 4 already had a text layer
    const pages = (await call<DocumentPage[]>("GET", `/documents/${doc.id}/pages`)).data;
    expect(pages[0]).toMatchObject({ page: 1, origin: "ocr", confidence: 0.91, needsCheck: false });
    expect(pages[1]).toMatchObject({ page: 2, origin: "ocr", confidence: 0.42, needsCheck: true });
    expect(pages[2]).toMatchObject({ page: 3, text: "", needsCheck: true });
    expect(pages[3]).toMatchObject({ page: 4, origin: "pdf", confidence: null, needsCheck: false });
    expect(doc.machineReadPages).toBe(2);
    expect(doc.pagesToCheck).toEqual([2, 3]);
    expect(doc.pagesWithText).toBe(3);
    expect(doc.textStatus).toBe("needs_text");

    // Machine-read text is searchable with its page number.
    const hits = (await call<{ page: number }[]>("GET", "/search?q=angular%20displacement")).data;
    expect(hits[0]?.page).toBe(1);
  });

  it("never overwrites typed text, and re-runs only for pages still missing", async () => {
    const doc = await uploadAndWait("Scan.pdf", await scannedPdf(3));
    await call("PUT", `/documents/${doc.id}/pages/3`, { text: "Typed by the student: centripetal acceleration a = v^2/r" });
    await call("PUT", `/documents/${doc.id}/pages/2`, { text: "Corrected: integral of sin x cos x dx" });
    ocrCalls = [];
    expect((await call("POST", `/documents/${doc.id}/ocr`)).status).toBe(202);
    await app.queue.idle();
    expect(ocrCalls).toEqual([]); // nothing left to read
    const pages = (await call<DocumentPage[]>("GET", `/documents/${doc.id}/pages`)).data;
    expect(pages[1]).toMatchObject({ origin: "manual", confidence: null, needsCheck: false });
    expect(pages[2]!.text).toMatch(/^Typed by the student/);
    const info = (await call<DocumentInfo>("GET", `/documents/${doc.id}`)).data;
    expect(info.textStatus).toBe("extracted");
    expect(info.pagesToCheck).toEqual([]);
  });

  it("tells the tutor that machine-read excerpts are approximate", async () => {
    await uploadAndWait("Mechanics notes.pdf", await scannedPdf(1));
    const conv = { courseId: 2, topicId: null } as Parameters<typeof retrieveSources>[1];
    const r = retrieveSources(db, conv, "angular displacement radians");
    expect(r.sources[0]?.machineRead).toBe(true);
    expect(formatSourcesBlock(r.sources, r.texts)).toMatch(/machine-read[\s\S]*don't quote formulas from it as exact/);
  });

  it("reports OCR as unavailable when no runner exists", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-ocr-"));
    dirs.push(dataDir);
    const db2 = openDatabase(":memory:");
    seedIfEmpty(db2);
    app = createApp({ db: db2, dataDir });
    const doc = await uploadAndWait("Scan.pdf", await scannedPdf(1));
    expect(doc.ocrAvailable).toBe(false);
    expect(doc.textStatus).toBe("needs_text");
    expect((await call("POST", `/documents/${doc.id}/ocr`)).status).toBe(501);
  });
});

describe("handwriting flags", () => {
  it("flags machine-read maths even when Vision is confident", async () => {
    const { ocrNeedsCheck } = await import("../src/server/materials/ocr");
    // Real output from the student's integration notes (confidence 0.81).
    expect(ocrNeedsCheck("4= sinx → du = cosxdx\nSsinn dx →- cosx + C\nsinax = 1- cos 2x", 0.81)).toBe(true);
    expect(ocrNeedsCheck("Rigid body: all particles have the same angular velocity but not the same linear speed", 0.95)).toBe(false);
  });
});

describe("retrieval", () => {
  it("drops near-identical excerpts from duplicate documents", async () => {
    const text = "Centripetal acceleration points towards the centre of the circle and equals v squared over r for uniform circular motion.";
    const pdf = async (extra: string) => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      d.addPage().drawText(text + extra, { x: 20, y: 700, size: 8, font: f });
      return d.save();
    };
    await uploadAndWait("Circular notes A.pdf", await pdf(""));
    const b = await uploadAndWait("Circular notes B.pdf", await pdf(" Copied from class."));
    expect(b.id).not.toBe((await call<DocumentInfo[]>("GET", "/documents")).data.at(-1)!.id);
    const conv = { courseId: 2, topicId: null } as Parameters<typeof retrieveSources>[1];
    expect(retrieveSources(db, conv, "centripetal acceleration circle").sources).toHaveLength(1);
  });
});

describe("linked supporting documents", () => {
  it("lets a SABIS document support a Cambridge course, labelled and only when linked", async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage().drawText("Simple harmonic motion: acceleration is proportional to displacement and directed towards equilibrium.", { x: 20, y: 700, size: 8, font: f });
    const doc = await uploadAndWait("SHM question book.pdf", await d.save()); // SABIS Physics (course 2)
    const cambridge = { courseId: 7, topicId: null } as Parameters<typeof retrieveSources>[1];

    // Not linked: Cambridge 9702 tutoring can't see it.
    expect(retrieveSources(db, cambridge, "simple harmonic motion acceleration").sources).toHaveLength(0);

    // Linking to its own course is ignored; unknown courses are rejected.
    expect((await call("PUT", `/documents/${doc.id}/links`, { courseIds: [999] })).status).toBe(400);
    const linked = (await call<DocumentInfo>("PUT", `/documents/${doc.id}/links`, { courseIds: [7, 2] })).data;
    expect(linked.alsoUsedIn.map((c) => c.id)).toEqual([7]);
    expect(linked.course.id).toBe(2); // still filed under SABIS Physics

    const r = retrieveSources(db, cambridge, "simple harmonic motion acceleration");
    expect(r.sources[0]?.fromCourse).toMatchObject({ curriculum: "sabis", name: "Physics" });
    expect(formatSourcesBlock(r.sources, r.texts)).toMatch(/supporting material from the student's SABIS Physics course/);
    const listed = (await call<DocumentInfo[]>("GET", "/documents?courseId=7")).data;
    expect(listed.map((x) => x.id)).toContain(doc.id);

    // Unlinking removes it again.
    await call("PUT", `/documents/${doc.id}/links`, { courseIds: [] });
    expect(retrieveSources(db, cambridge, "simple harmonic motion acceleration").sources).toHaveLength(0);
  });
});
