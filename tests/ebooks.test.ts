/** SABIS e-book capture: session safety, dedupe, completeness report and textbook retrieval (synthetic pages only). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { seedIfEmpty } from "../src/server/db/seed";
import { formatSourcesBlock, retrieveSources } from "../src/server/tutor";
import { decodeGlyphTokens, labelContinuity, notationIssues } from "../src/server/routes/ebooks";

const SABIS = "https://master-cms.sabis.net";
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// Synthetic, original stand-in pages (no real textbook content).
const PAGES = [
  { seq: 1, label: "901", section: "Front matter", text: "Title page" },
  { seq: 2, label: "1", section: "Textbook · Chapter 1", text: "Chapter 1 Sequences. An arithmetic sequence has a common difference d, with general term a_n = a_1 + (n - 1)d." },
  { seq: 3, label: "2", section: "Textbook · Chapter 1", text: "A geometric sequence has a common ratio r; its general term is a_n = a_1 r^(n - 1)." },
  { seq: 4, label: "71", section: "Textbook · Chapter 2", text: "Chapter 2 Series. The sum of an infinite geometric series converges when |r| < 1." },
  { seq: 5, label: "121", section: "Textbook · Chapter 3", text: "Chapter 3 Differential equations. Separable equations are solved by separating variables and integrating both sides." },
];

describe("e-book capture", () => {
  let app: ReturnType<typeof createApp>;
  let db: ReturnType<typeof openDatabase>;
  const call = async <T>(method: string, path: string, body?: unknown, origin?: string) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (origin) headers.Origin = origin;
    const res = await app.request(`/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, headers: res.headers, data: (text ? JSON.parse(text) : null) as T };
  };

  let dataDir = "";
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "studyos-ebook-"));
    dirs.push(dataDir);
    db = openDatabase(":memory:");
    seedIfEmpty(db);
    app = createApp({ db, dataDir });
  });

  async function capture(token: string) {
    const book = await call<{ documentId: number; capturedSeqs: number[] }>(
      "POST",
      "/ebooks/capture/book",
      { token, ebookId: "21-02024-25", version: "3", title: "Calculus II (Textbook)", subject: "Mathematics", courseId: 1 },
      SABIS,
    );
    expect(book.status).toBe(200);
    expect(book.headers.get("access-control-allow-origin")).toBe(SABIS);
    for (const p of PAGES)
      expect(
        (
          await call(
            "POST",
            "/ebooks/capture/page",
            { token, documentId: book.data.documentId, confidence: 0.9, ...p, imageBase64: Buffer.from("jpg").toString("base64") },
            SABIS,
          )
        ).status,
      ).toBe(200);
    return book.data.documentId;
  }

  it("only opens a session from this Mac and only accepts captures with its token", async () => {
    expect((await call("POST", "/ebooks/session", undefined, "https://evil.example")).status).toBe(403);
    const pre = await app.request("/api/ebooks/capture/page", {
      method: "OPTIONS",
      headers: { Origin: SABIS, "Access-Control-Request-Private-Network": "true" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-private-network")).toBe("true");
    expect((await app.request("/api/ebooks/capture/page", { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status).toBe(403);
    const book = { ebookId: "21-02024-25", version: "3", title: "t", courseId: 1 };
    expect((await call("POST", "/ebooks/capture/book", { token: "x".repeat(20), ...book }, SABIS)).status).toBe(403);
    const { data } = await call<{ token: string }>("POST", "/ebooks/session", undefined, "http://127.0.0.1:5173");
    expect(data.token).toMatch(/^[0-9a-f]{48}$/);
    expect((await call("POST", "/ebooks/capture/book", { token: "y".repeat(48), ...book }, SABIS)).status).toBe(403);
  });

  it("stores pages once (re-capture updates in place), reports completeness, and keeps labels and sections", async () => {
    const { data } = await call<{ token: string }>("POST", "/ebooks/session");
    const id = await capture(data.token);
    expect(await capture(data.token)).toBe(id);
    const count = db.$client.prepare("select count(*) as n from document_pages where document_id = ?").get(id) as { n: number };
    expect(count.n).toBe(PAGES.length);
    // A gap and an empty page are reported.
    await call("POST", "/ebooks/capture/page", { token: data.token, documentId: id, seq: 7, label: "123", section: "Textbook · Chapter 3", text: "", confidence: 1 }, SABIS);
    const stats = (
      await call<{ pages: number; missingSeqs: number[]; emptyPages: number[]; sections: { section: string }[] }>(
        "POST",
        "/ebooks/capture/finish",
        { token: data.token, documentId: id },
        SABIS,
      )
    ).data;
    expect(stats.pages).toBe(6);
    expect(stats.missingSeqs).toEqual([6]);
    expect(stats.emptyPages).toEqual([7]);
    expect((db.$client.prepare("select text_status as s from documents where id = ?").get(id) as { s: string }).s).toBe("extracted");
    expect(stats.sections.map((s) => s.section)).toContain("Textbook · Chapter 2");
    expect((await call("GET", `/ebooks/${id}/stats`)).status).toBe(200);
    expect((await app.request(`/api/ebooks/${id}/pages/2/image`)).status).toBe(200);
  });

  it("retrieves textbook passages with book page labels and sections, chapter by chapter", async () => {
    const { data } = await call<{ token: string }>("POST", "/ebooks/session");
    const id = await capture(data.token);
    // Book p. 71 had maths that couldn't be rebuilt reliably.
    db.$client.prepare("update document_pages set confidence = 0.4 where document_id = ? and page = 4").run(id);
    await call("POST", "/ebooks/capture/finish", { token: data.token, documentId: id }, SABIS);

    const geo = retrieveSources(db, { courseId: 1, topicId: null }, "common ratio of a geometric sequence");
    expect(geo.sources[0]).toMatchObject({ documentId: id, pageLabel: "2", section: "Textbook · Chapter 1" });

    const ch3 = retrieveSources(db, { courseId: 1, topicId: null }, "Explain everything in Calculus II Chapter 3");
    expect(ch3.sources.length).toBeGreaterThan(0);
    expect(ch3.sources.every((s) => s.section === "Textbook · Chapter 3")).toBe(true);

    // Book p. 71's maths is unreliable: kept out of AI answers (still searchable and flagged for the student).
    const series = retrieveSources(db, { courseId: 1, topicId: null }, "when does an infinite geometric series converge");
    expect(series.sources.some((s) => s.pageLabel === "71")).toBe(false);
    const block = formatSourcesBlock(geo.sources, geo.texts);
    expect(block).toMatch(/Textbook · Chapter 1, page 2/);

    const docs = (await call<{ id: number; pagesToCheck: number[] }[]>("GET", "/documents?courseId=1")).data;
    expect(docs.find((d) => d.id === id)?.pagesToCheck).toEqual([4]);
  });

  it("imports a downloaded capture file without duplicating an existing capture", async () => {
    const file = {
      format: "studyos-ebook-capture-1",
      ebookId: "21-02024-25",
      version: "3",
      title: "Calculus II (Textbook)",
      subject: "Mathematics",
      courseId: 1,
      pages: PAGES.map((p) => ({ ...p, confidence: 0.9 })),
    };
    const a = await call<{ documentId: number; pages: number }>("POST", "/ebooks/import", file);
    expect(a.status).toBe(200);
    expect(a.data.pages).toBe(PAGES.length);
    const b = await call<{ documentId: number; pages: number }>("POST", "/ebooks/import", file);
    expect(b.data).toMatchObject({ documentId: a.data.documentId, pages: PAGES.length });
    expect((await call("POST", "/ebooks/import", file, SABIS)).status).toBe(403);
    expect(retrieveSources(db, { courseId: 1, topicId: null }, "separable equations").sources[0]?.pageLabel).toBe("121");
  });

  it("decodes private maths glyphs per font with the verified map; unknown ones are flagged, never guessed", async () => {
    const map = { f45: { E001: "∫", E002: "π" }, f46: { E001: "≤", E009: null } };
    const d = decodeGlyphTokens("⟦f45:E001⟧ x dx and ⟦f46:E001⟧ 2⟦f45:E002⟧ ⟦f46:E009⟧ ⟦f99:E001⟧", map);
    expect(d.text).toBe("∫ x dx and ≤ 2π ⟨?⟩ ⟨?⟩");
    expect(d.unresolved).toBe(2);

    mkdirSync(join(dataDir, "ebooks", "maps"), { recursive: true });
    writeFileSync(join(dataDir, "ebooks", "maps", "21-02024-25@3.json"), JSON.stringify({ map: { f45generic: { "0xE001": "∫" } } }));
    const file = {
      format: "studyos-ebook-capture-2", ebookId: "21-02024-25", version: "3", title: "Calculus II (Textbook)", subject: "Mathematics", courseId: 1,
      pages: [
        { seq: 1, label: "150", section: "Textbook · Chapter 4", text: "Integration by substitution: ⟦f45:E001⟧ f(g(x)) g′(x) dx", confidence: 1, stacked: 0, html: '<div><img src="https://cdn.example/x/images/bg001.jpg"><span>Integration</span><script>alert(1)</script></div>' },
        { seq: 2, label: "151", section: "Textbook · Chapter 4", text: "Substitution with an unknown sign ⟦f45:E00F⟧ here", confidence: 1, stacked: 0, html: '<img src="images/bg002_00.jpg"><span>x</span>' },
      ],
    };
    const r = await call<{ documentId: number; flaggedPages: { label: string }[] }>("POST", "/ebooks/import", file);
    expect(r.data.flaggedPages.map((p) => p.label)).toEqual(["151"]);
    const text = (db.$client.prepare("select text from document_pages where document_id = ? and page = 1").get(r.data.documentId) as { text: string }).text;
    expect(text).toContain("∫ f(g(x))");
    // The flagged page is searchable for the student but kept out of AI retrieval.
    const srcs = retrieveSources(db, { courseId: 1, topicId: null }, "substitution");
    expect(srcs.sources.map((s) => s.pageLabel)).toEqual(["150"]);
    const view = await app.request(`/api/ebooks/${r.data.documentId}/pages/1/view`);
    const html = await view.text();
    expect(view.headers.get("content-security-policy")).toMatch(/script-src 'none'/);
    expect(html).not.toMatch(/<script/);
    expect(html).toContain(`/api/ebooks/${r.data.documentId}/pages/1/image`);
    // The viewer's own pages use a relative image path.
    expect(await (await app.request(`/api/ebooks/${r.data.documentId}/pages/2/view`)).text()).toContain(`src="/api/ebooks/${r.data.documentId}/pages/2/image"`);
  });

  it("finds skipped and doubled printed pages inside a run, but not between runs", () => {
    expect(labelContinuity(["901", "902", "1", "2", "4", "5", "1001", "1002", "1002"])).toEqual({ missingLabels: ["3"], duplicateLabels: ["1002"] });
  });

  it("lists each page's printed number and section for the side-by-side viewer", async () => {
    const { data } = await call<{ token: string }>("POST", "/ebooks/session");
    const id = await capture(data.token);
    const pages = (await call<{ page: number; label: string; section: string }[]>("GET", `/documents/${id}/pages`)).data;
    expect(pages[1]).toMatchObject({ page: 2, label: "1", section: "Textbook · Chapter 1" });
  });

  it("keeps pages whose image shows notation the text lacks (roots, bars, drawn signs) out of AI answers", async () => {
    const zero = { radicals: 0, overlines: 0, inlineRules: 0, fractionBars: 0 };
    expect(notationIssues({ ...zero, fractionBars: 1 }, "x = (a)/(b)")).toEqual([]);
    expect(notationIssues({ ...zero, radicals: 1 }, "x = 2")).toHaveLength(1);
    expect(notationIssues({ ...zero, fractionBars: 2 }, "x = (a)/(b)")).toHaveLength(1);

    const { data } = await call<{ token: string }>("POST", "/ebooks/session");
    const id = await capture(data.token);
    db.$client.prepare("update document_pages set confidence = 0.95 where document_id = ?").run(id);
    expect((await call("POST", `/ebooks/${id}/audit`, { pages: { "3": { ...zero, radicals: 1 } } }, "https://evil.example")).status).toBe(403);
    const r = await call<{ flagged: { label: string }[] }>("POST", `/ebooks/${id}/audit`, { pages: { "3": { ...zero, radicals: 1 }, "2": zero } });
    expect(r.data.flagged.map((f) => f.label)).toEqual(["2"]);
    const conf = (seq: number) => (db.$client.prepare("select confidence as c from document_pages where document_id = ? and page = ?").get(id, seq) as { c: number }).c;
    expect(conf(3)).toBe(0.5);
    expect(conf(2)).toBe(0.95);
    // A later re-capture of the page keeps the cap.
    await capture(data.token);
    expect(conf(3)).toBeLessThanOrEqual(0.5);
  });

  it("replaces text with the evidence-based re-extraction and keeps unplaced notation flagged", async () => {
    const { data } = await call<{ token: string }>("POST", "/ebooks/session");
    const id = await capture(data.token);
    expect((await call("POST", `/ebooks/${id}/reextract`, { pages: [] }, "https://evil.example")).status).toBe(403);
    const r = await call<{ verified: number; flagged: { label: string; why: string[] }[] }>("POST", `/ebooks/${id}/reextract`, {
      pages: [
        { seq: 2, text: "Speed v = √((2E)/(m))", issues: { overlines: 0 } },
        { seq: 3, text: "A bar over x here", issues: { overlines: 1 } },
        { seq: 4, text: "⎛ 1 ⎞\n⎝ 2 ⎠", issues: {} },
      ],
    });
    expect(r.data.verified).toBe(1);
    expect(r.data.flagged).toEqual([
      { seq: 3, label: "2", why: ["overlines: 1"] },
      { seq: 4, label: "71", why: ["stretched brackets: 4"] },
    ]);
    const row = db.$client.prepare("select text, confidence from document_pages where document_id = ? and page = 2").get(id) as { text: string; confidence: number };
    expect(row).toEqual({ text: "Speed v = √((2E)/(m))", confidence: 0.95 });
    expect(retrieveSources(db, { courseId: 1, topicId: null }, "speed √((2E)/(m))").sources[0]?.pageLabel).toBe("1");
  });

  it("keeps raw (not yet rebuilt) captured pages out of AI answers even when their symbols decode", async () => {
    mkdirSync(join(dataDir, "ebooks", "maps"), { recursive: true });
    writeFileSync(join(dataDir, "ebooks", "maps", "21-02024-25@3.json"), JSON.stringify({ map: { f45generic: { "0xE001": "∫" } } }));
    const file = { format: "studyos-ebook-capture-2", ebookId: "21-02024-25", version: "3", title: "Calculus II", subject: "Mathematics", courseId: 1,
      pages: [{ seq: 1, label: "150", section: "Textbook · Chapter 4", text: "raw ⟦f45:E001⟧ x dx", confidence: 0.3 }] };
    const r = await call<{ documentId: number }>("POST", "/ebooks/import", file);
    expect((db.$client.prepare("select confidence as c from document_pages where document_id = ?").get(r.data.documentId) as { c: number }).c).toBe(0.3);
  });
});
