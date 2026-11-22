/** SABIS e-book capture: session safety, dedupe, completeness report and textbook retrieval (synthetic pages only). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { seedIfEmpty } from "../src/server/db/seed";
import { formatSourcesBlock, retrieveSources } from "../src/server/tutor";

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

  beforeEach(() => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-ebook-"));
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

    const series = retrieveSources(db, { courseId: 1, topicId: null }, "when does an infinite geometric series converge");
    const s71 = series.sources.find((s) => s.pageLabel === "71")!;
    expect(s71.approxMath).toBe(true);
    const block = formatSourcesBlock(series.sources, series.texts);
    expect(block).toMatch(/Textbook · Chapter 2, page 71/);
    expect(block).toMatch(/maths was rebuilt from the page layout/);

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
});
