/**
 * Revision notes and flashcards: spaced repetition (pure), local card suggestions,
 * and the API workflow with a scripted fake provider (offline, no real AI calls).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { CardSuggestion, CourseDetail, Flashcard, FlashcardDeck, RevisionNote, RevisionNoteSummary } from "../src/shared/api";
import { NEW_CARD, cardsFromNotes, intervalLabel, previewIntervals, review } from "../src/shared/srs";
import { createRegistry, setPaidApiEnabled } from "../src/server/ai/registry";
import type { GenerateRequest, ModelProvider, StreamEvent } from "../src/server/ai/types";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { aiUsage, flashcards } from "../src/server/db/schema";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import { parseCardReply } from "../src/server/routes/notes";
import type { ProviderId } from "../src/shared/models";
import { eq } from "drizzle-orm";

const NOW = new Date(2026, 10, 22, 18, 0, 0);
const TODAY = "2026-11-22";
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// --------------------------------------------------------------- scheduler
describe("spaced repetition", () => {
  it("grows intervals with Good, resets on Again, and keeps ease in bounds", () => {
    const a = review(NEW_CARD, 3, TODAY);
    expect(a).toMatchObject({ intervalDays: 1, reps: 1, due: "2026-11-23" });
    const b = review(a, 3, "2026-11-23");
    expect(b.intervalDays).toBe(3);
    const c = review(b, 3, "2026-11-26");
    expect(c.intervalDays).toBe(8); // 3 × 2.5 rounded
    const lapse = review(c, 1, "2026-12-04");
    expect(lapse).toMatchObject({ intervalDays: 0, reps: 0, lapses: 1, due: "2026-12-04" });
    expect(lapse.ease).toBeCloseTo(2.3);
    let s = { ...NEW_CARD };
    for (let i = 0; i < 20; i++) s = review(s, 1, TODAY);
    expect(s.ease).toBe(1.3);
    expect(review(NEW_CARD, 4, TODAY).intervalDays).toBe(3);
  });

  it("caps intervals so a card comes back before the exam", () => {
    const mature = { intervalDays: 20, ease: 2.5, reps: 4, lapses: 0 };
    expect(review(mature, 3, TODAY).intervalDays).toBe(50);
    expect(review(mature, 3, TODAY, 5).intervalDays).toBe(4);
    expect(review(mature, 4, TODAY, 1).intervalDays).toBeGreaterThan(1); // exam tomorrow: no cap below 1 day
    expect(previewIntervals(NEW_CARD, TODAY)).toEqual({ 1: 0, 2: 1, 3: 1, 4: 3 });
    // Hard < Good < Easy once a card has been seen.
    const seen = review(NEW_CARD, 3, TODAY);
    expect(previewIntervals(seen, TODAY)).toEqual({ 1: 0, 2: 2, 3: 3, 4: 4 });
    expect(previewIntervals({ intervalDays: 3, ease: 2.5, reps: 2, lapses: 0 }, TODAY)).toEqual({ 1: 0, 2: 4, 3: 8, 4: 10 });
    expect([0, 3, 21, 90, 400].map(intervalLabel)).toEqual(["now", "3d", "3w", "3mo", "1y"]);
  });

  it("suggests cards from definitions and Q/A lines without AI", () => {
    const md = [
      "## Definitions",
      "- **Gravitational potential**: work done per unit mass bringing a mass from infinity [S1]",
      "- **Field strength** — force per unit mass",
      "- **Field strength**: duplicate is dropped",
      "## Quick check",
      "Q: Why is $\\phi$ negative?",
      "",
      "A: Zero is at infinity and the force is attractive.",
      "- Q: Unit of $g$?",
      "- A: N kg$^{-1}$",
      "Plain sentence with no pattern.",
    ].join("\n");
    expect(cardsFromNotes(md)).toEqual([
      { front: "Gravitational potential", back: "work done per unit mass bringing a mass from infinity" },
      { front: "Field strength", back: "force per unit mass" },
      { front: "Why is $\\phi$ negative?", back: "Zero is at infinity and the force is attractive." },
      { front: "Unit of $g$?", back: "N kg$^{-1}$" },
    ]);
    expect(parseCardReply('Here you go: [{"front":"F = ?","back":"$F = ma$ [S2]"}]')).toEqual([{ front: "F = ?", back: "$F = ma$" }]);
    expect(parseCardReply("**Mass**: amount of matter")).toEqual([{ front: "Mass", back: "amount of matter" }]);
  });
});

// ------------------------------------------------------------------ API
let script = "";
let lastRequest: GenerateRequest | null = null;
let calls = 0;
function fake(id: ProviderId, local: boolean): ModelProvider {
  return {
    id,
    label: `Fake ${id}`,
    local,
    dataFlow: "test",
    status: async () => ({ available: true }),
    async *stream(req): AsyncIterable<StreamEvent> {
      calls++;
      lastRequest = req;
      yield { type: "text", text: script };
      yield {
        type: "done",
        stopReason: "end_turn",
        model: req.model,
        usage: { inputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 400 },
      };
    },
  };
}

const NOTE_REPLY = [
  "## Key ideas",
  "- Gravitational potential at a point is the work done per unit mass bringing a test mass from infinity [S1].",
  "- Potential is always negative near a mass [S1]. Also from a page that wasn't offered [S7].",
  "## Definitions",
  "- **Gravitational potential**: work done per unit mass from infinity",
  "## Quick check",
  "Q: What is the potential at infinity?",
  "A: Zero.",
].join("\n");

describe("notes and flashcards workflow", () => {
  let app: ReturnType<typeof createApp>;
  let db: ReturnType<typeof openDatabase>;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  };
  let topicId = 0;
  let chapterId = 0;

  beforeEach(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-notes-"));
    dirs.push(dataDir);
    db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    setPaidApiEnabled(db, true);
    script = NOTE_REPLY;
    lastRequest = null;
    calls = 0;
    app = createApp({ db, dataDir, now: () => NOW, ai: createRegistry([fake("anthropic", false), fake("ollama", true)]) });
    await call("PUT", "/ai/default-model", { model: "claude-sonnet-5-5" });
    const course = (await call<CourseDetail>("GET", "/courses/7")).data; // Cambridge Physics 9702
    const ch = course.chapters.find((c) => /gravit/i.test(c.title)) ?? course.chapters[0]!;
    chapterId = ch.id;
    topicId = ch.topics[0]!.id;
    await call("POST", "/documents/text", {
      courseId: 7,
      title: "Fields notes",
      kind: "notes",
      text: "Gravitational potential at a point is the work done per unit mass in bringing a small test mass from infinity to that point. The potential is always negative.",
    });
  });

  it("drafts grounded notes only after consent, validates citations, and logs usage", async () => {
    const blocked = await call<{ consentRequired: { scopes: string[] } }>("POST", "/notes/draft", { courseId: 7, topicId });
    expect(blocked.status).toBe(409);
    expect(blocked.data.consentRequired.scopes).toEqual(["chat", "materials"]);
    expect(calls).toBe(0);

    await call("POST", "/ai/consent", { provider: "anthropic", scopes: ["chat", "materials"] });
    const r = await call<RevisionNote>("POST", "/notes/draft", { courseId: 7, topicId, focus: "definitions" });
    expect(r.status).toBe(201);
    const n = r.data;
    expect(n).toMatchObject({ origin: "ai", grounding: "materials", cited: [1], edited: false });
    expect(n.chapter?.id).toBe(chapterId);
    expect(n.content).not.toContain("[S7]");
    expect(n.sources[0]?.title).toBe("Fields notes");
    expect(lastRequest!.system).toContain("Cambridge International AS & A Level Physics (9702)");
    expect(lastRequest!.system).toContain("**Term**: meaning");
    expect(lastRequest!.messages[0]!.content).toContain("<sources>");
    expect(lastRequest!.messages[0]!.content).toContain("focus on: definitions");
    expect(db.select().from(aiUsage).all().map((u) => u.purpose)).toEqual(["notes"]);

    const list = (await call<RevisionNoteSummary[]>("GET", "/notes?courseId=7")).data;
    expect(list.map((x) => x.id)).toEqual([n.id]);
    expect((await call("POST", "/notes/draft", { courseId: 7 })).status).toBe(400);
    expect((await call("POST", "/notes/draft", { courseId: 1, topicId })).status).toBe(400);
  });

  it("editing a note keeps only citations still in the text", async () => {
    await call("POST", "/ai/consent", { provider: "anthropic", scopes: ["chat", "materials"] });
    const n = (await call<RevisionNote>("POST", "/notes/draft", { courseId: 7, topicId })).data;
    const e = (await call<RevisionNote>("PATCH", `/notes/${n.id}`, { content: "My own words now, no marks." })).data;
    expect(e).toMatchObject({ edited: true, cited: [], grounding: "general" });
    const m = (await call<RevisionNote>("POST", "/notes", { courseId: 7, topicId, title: "Hand notes", content: "**Mass**: amount of matter" })).data;
    expect(m).toMatchObject({ origin: "manual", grounding: "none", chapter: { id: chapterId } });
  });

  it("suggests cards locally (no AI), saves the accepted ones, and reviews them with spaced repetition", async () => {
    const note = (await call<RevisionNote>("POST", "/notes", { courseId: 7, topicId, title: "Fields", content: NOTE_REPLY })).data;
    const s = (await call<{ cards: CardSuggestion[]; via: string }>("POST", "/flashcards/suggest", { noteId: note.id })).data;
    expect(s.via).toBe("local");
    expect(s.cards.map((c) => c.front)).toEqual(["Gravitational potential", "What is the potential at infinity?"]);
    expect(calls).toBe(0);

    const saved = await call<Flashcard[]>("POST", "/flashcards", { courseId: 7, topicId, noteId: note.id, origin: "notes", cards: s.cards });
    expect(saved.status).toBe(201);
    expect(saved.data.every((c) => c.isDue && c.due === TODAY && c.topic?.id === topicId)).toBe(true);
    expect((await call<RevisionNote>("GET", `/notes/${note.id}`)).data.cardCount).toBe(2);

    const [first, second] = saved.data;
    const good = (await call<Flashcard>("POST", `/flashcards/${first!.id}/review`, { rating: 3 })).data;
    expect(good).toMatchObject({ intervalDays: 1, due: "2026-11-23", isDue: false, reps: 1 });
    const again = (await call<Flashcard>("POST", `/flashcards/${second!.id}/review`, { rating: 1 })).data;
    expect(again).toMatchObject({ intervalDays: 0, isDue: true });

    const due = (await call<Flashcard[]>("GET", "/flashcards?due=1")).data;
    expect(due.map((c) => c.id)).toEqual([second!.id]);
    const decks = (await call<FlashcardDeck[]>("GET", "/flashcards/decks")).data;
    expect(decks).toHaveLength(1);
    expect(decks[0]).toMatchObject({ total: 2, due: 1, newCards: 0, reviewedToday: 2, course: { id: 7 } });

    await call("PATCH", `/flashcards/${second!.id}`, { suspended: true });
    expect((await call<Flashcard[]>("GET", "/flashcards?due=1")).data).toHaveLength(0);
    expect((await call("POST", `/flashcards/${second!.id}/review`, { rating: 3 })).status).toBe(409);
    expect((await call("POST", `/flashcards/${first!.id}/review`, { rating: 5 })).status).toBe(400);

    // Deleting the note keeps the cards.
    expect((await call("DELETE", `/notes/${note.id}`)).status).toBe(204);
    expect((await call<Flashcard[]>("GET", "/flashcards?courseId=7")).data.map((c) => c.noteId)).toEqual([null, null]);
  });

  it("caps intervals before the course's next exam", async () => {
    expect((await call("POST", "/exams", { courseId: 7, title: "P4 mock", date: "2026-11-26", kind: "mock" })).status).toBe(201);
    const [card] = (await call<Flashcard[]>("POST", "/flashcards", { courseId: 7, cards: [{ front: "g near Earth", back: "9.81 N/kg" }] })).data;
    expect(card!.daysToExam).toBe(4);
    db.update(flashcards).set({ reps: 4, intervalDays: 20 }).where(eq(flashcards.id, card!.id)).run();
    const r = (await call<Flashcard>("POST", `/flashcards/${card!.id}/review`, { rating: 4 })).data;
    expect(r).toMatchObject({ intervalDays: 3, due: "2026-11-25" });
  });

  it("AI card suggestions need consent for a materials-based note and fall back to patterns on bad JSON", async () => {
    await call("POST", "/ai/consent", { provider: "anthropic", scopes: ["chat"] });
    const blocked = await call<{ consentRequired: { scopes: string[] } }>("POST", "/notes/draft", { courseId: 7, topicId });
    expect(blocked.data.consentRequired.scopes).toEqual(["materials"]);
    await call("POST", "/ai/consent", { provider: "anthropic", scopes: ["chat", "materials"] });
    const note = (await call<RevisionNote>("POST", "/notes/draft", { courseId: 7, topicId })).data;

    script = '[{"front":"Define gravitational potential","back":"Work done per unit mass from infinity [S1]"}]';
    const ai = (await call<{ cards: CardSuggestion[]; via: string }>("POST", "/flashcards/suggest", { noteId: note.id, ai: true })).data;
    expect(ai).toMatchObject({ via: "ai", cards: [{ front: "Define gravitational potential", back: "Work done per unit mass from infinity" }] });
    expect(lastRequest!.messages[0]!.content).toContain("<notes");
    expect(lastRequest!.system).toContain("Return ONLY a JSON array");

    script = "Sorry, here are some:\n- **Potential**: negative near masses";
    const fallback = (await call<{ cards: CardSuggestion[] }>("POST", "/flashcards/suggest", { noteId: note.id, ai: true })).data;
    expect(fallback.cards).toEqual([{ front: "Potential", back: "negative near masses" }]);
    expect(db.select().from(aiUsage).all().map((u) => u.purpose)).toEqual(["notes", "flashcards", "flashcards"]);
  });

  it("validates placement and refuses paid models while paid billing is off", async () => {
    expect((await call("POST", "/flashcards", { courseId: 1, topicId, cards: [{ front: "a", back: "b" }] })).status).toBe(400);
    expect((await call("POST", "/flashcards", { courseId: 7, cards: [] })).status).toBe(400);
    setPaidApiEnabled(db, false);
    const r = await call<{ error: string }>("POST", "/notes/draft", { courseId: 7, topicId });
    expect(r.status).toBe(503);
    expect(r.data.error).toMatch(/paid API billing is turned off/);
    expect(calls).toBe(0);
  });
});
