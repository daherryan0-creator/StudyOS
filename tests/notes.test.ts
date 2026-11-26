/**
 * Revision notes and flashcards: spaced repetition (pure), local card suggestions,
 * and the API workflow with a scripted fake provider (offline, no real AI calls).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { parseBlocks, replaceSection, splitSections, subjectOf } from "../src/shared/notes";
import { gatherChapter, parseExclusions, relevant } from "../src/server/notes/gather";
import { noteSystemPrompt } from "../src/server/notes/prompt";
import { cleanBookmark } from "../src/server/materials/store";
import { courseContext } from "../src/server/tutor";
import type { CardSuggestion, CourseDetail, Flashcard, FlashcardDeck, NotePreview, RevisionNote, RevisionNoteSummary } from "../src/shared/api";
import { NEW_CARD, cardsFromNotes, intervalLabel, previewIntervals, review } from "../src/shared/srs";
import { createRegistry, setPaidApiEnabled } from "../src/server/ai/registry";
import type { GenerateRequest, ModelProvider, StreamEvent } from "../src/server/ai/types";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { aiUsage, documentPages, documents, flashcards } from "../src/server/db/schema";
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
    // The fixture note below is about gravitational potential: use that topic.
    topicId = (ch.topics.find((t) => /potential/i.test(t.title)) ?? ch.topics[0]!).id;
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
    expect(lastRequest!.system).toContain(":::formula");
    expect(lastRequest!.system).toContain("MODE: FULL CHAPTER EXPLANATION");
    expect(lastRequest!.system).toContain("SUBJECT: PHYSICS");
    expect(lastRequest!.messages[0]!.content).toContain("<sources>");
    expect(lastRequest!.messages[0]!.content).toContain("The student adds: definitions");
    expect(lastRequest!.messages[0]!.content).toContain("<scope>");
    expect(n.mode).toBe("full");
    expect(n.quality).not.toBeNull();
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

  it("builds chapter-wide notes: every subsection, exam scope and exclusions respected, checked before saving", async () => {
    await call("POST", "/ai/consent", { provider: "anthropic", scopes: ["chat", "materials"] });
    const course = (await call<CourseDetail>("GET", "/courses/7")).data;
    const ch = course.chapters.find((c) => c.id === chapterId)!;
    const [t1, t2] = ch.topics;
    // The chapter's second subsection is excluded by hand.
    const preview = (await call<NotePreview>("POST", "/notes/preview", { courseId: 7, chapterId, mode: "full", exclude: [t2!.title] })).data;
    expect(preview.coverage.find((c) => c.title === t2!.title)?.excluded).toBe(true);
    expect(preview.coverage.find((c) => c.title === t1!.title)?.excluded).toBe(false);
    expect(calls).toBe(0); // the preview never calls the AI

    script = [
      `# ${ch.title}`,
      `## ${t1!.title}`,
      ":::definition Gravitational potential",
      "Work done per unit mass bringing a small mass from infinity [S1].",
      ":::",
      ":::formula Potential near a point mass",
      "$$\\phi = -\\frac{GM}{r}$$",
      "where $G$ is the gravitational constant ($\\text{N m}^2\\,\\text{kg}^{-2}$), $M$ the mass (kg), $r$ the distance (m).",
      ":::",
      ":::practice Easy",
      "Find $\\phi$ at the surface.",
      ":::",
      "Broken maths here: $\\frac{1}{$",
      `## ${t2!.title}`,
      "This one was excluded.",
    ].join("\n");
    const n = (await call<RevisionNote>("POST", "/notes/draft", { courseId: 7, chapterId, mode: "full", exclude: [t2!.title] })).data;
    expect(lastRequest!.messages[0]!.content).toMatch(new RegExp(`EXCLUDED: ${t2!.title.replace(/[()]/g, ".")}`));
    expect(n.mode).toBe("full");
    expect(n.quality!.excludedPresent).toEqual([t2!.title]);
    expect(n.quality!.notationErrors.length).toBe(1);
    expect(n.quality!.unhiddenSolutions).toBe(1);
    expect(n.quality!.undefinedSymbols).toEqual([]);
    expect(n.coverage.length).toBe(ch.topics.length);

    // Regenerating one section keeps the others and renumbers its citations against the note's sources.
    script = `## ${t1!.title}\n:::key Potential\nAlways negative near a mass [S1].\n:::`;
    const r = (await call<RevisionNote>("POST", `/notes/${n.id}/sections/0`, { action: "more_detail" })).data;
    expect(lastRequest!.messages[0]!.content).toContain("MORE DETAIL");
    expect(r.content).toContain(":::key Potential");
    expect(r.content).toContain(`## ${t2!.title}`);
    expect(r.content).not.toContain(":::definition Gravitational potential");
    expect((await call("POST", `/notes/${n.id}/sections/9`, { action: "regenerate" })).status).toBe(400);

    // Re-checking after an edit runs locally.
    const before = calls;
    await call("PATCH", `/notes/${n.id}`, { content: `# x\n## ${t1!.title}\nFixed.` });
    const checked = (await call<RevisionNote>("POST", `/notes/${n.id}/check`)).data;
    expect(checked.quality!.excludedPresent).toEqual([]);
    expect(calls).toBe(before);
  });
});

describe("revision-guide block syntax", () => {
  it("splits sections, parses callouts (nested), plots, and replaces one section", () => {
    const md = "# T\nintro\n## 1.1 A\n:::definition X\nmeaning\n:::\n:::practice Q1\nask\n:::solution\nanswer\n:::\n:::\n```plot\n{\"fn\":\"x^2\",\"x\":[-2,2]}\n```\n## 1.2 B\ntext";
    const p = splitSections(md);
    expect(p.preamble).toBe("# T\nintro");
    expect(p.sections.map((s) => s.title)).toEqual(["1.1 A", "1.2 B"]);
    const blocks = parseBlocks(p.sections[0]!.body);
    expect(blocks.map((b) => b.type)).toEqual(["callout", "callout", "plot"]);
    const practice = blocks[1] as Extract<(typeof blocks)[number], { type: "callout" }>;
    expect(practice.kind).toBe("practice");
    expect(practice.blocks.some((b) => b.type === "callout" && b.kind === "solution")).toBe(true);
    expect((blocks[2] as { spec: { fn: string[] } }).spec.fn).toEqual(["x^2"]);
    const r = replaceSection(md, 1, "## 1.2 B (better)\nnew");
    expect(splitSections(r).sections.map((s) => s.title)).toEqual(["1.1 A", "1.2 B (better)"]);
    expect(r).toContain(":::definition X");
  });

  it("reads exclusions from the focus box and the subject from the course", () => {
    expect(parseExclusions("derivations please, not 2.3 and Atomic Spectra")).toEqual(["2.3", "Atomic Spectra"]);
    expect(parseExclusions("not 2.3; not 2.5")).toEqual(["2.3", "2.5"]);
    expect(relevant("Calculating Elasticities (5.2)", "Opportunity cost and the production possibility frontier")).toBe(false);
    expect(relevant("Calculating Elasticities (5.2)", "Calculate the price elasticity using the midpoint formula")).toBe(true);
    expect(relevant("Price Elasticity of Demand (5.1)", "The demand curve shows price and quantity")).toBe(false);
    expect(subjectOf("Calculus II")).toBe("math");
    expect(subjectOf("Physics", "9702")).toBe("physics");
    expect(subjectOf("Interactions and Compounds II")).toBe("general");
  });
});

describe("textbook contents → course outline, and Economics", () => {
  it("cleans bookmark titles", () => {
    expect(cleanBookmark("7 The Production Process: The Behavior of Profit-Maximizing Firms Chap")).toBe("7 The Production Process: The Behavior of Profit-Maximizing Firms");
    expect(cleanBookmark("24 The Government and Fiscal Policy 24")).toBe("24 The Government and Fiscal Policy");
    expect(cleanBookmark("7 The Production Process: Firms Chapter Outline")).toBe("7 The Production Process: Firms");
    expect(cleanBookmark("30 Household and Firm Behavior in the Macroeconomy: a Further Look1")).toBe("30 Household and Firm Behavior in the Macroeconomy: a Further Look");
    expect(cleanBookmark("27 Policy Effects and Cost Shocks in the As/ad Model")).toBe("27 Policy Effects and Cost Shocks in the AS/AD Model");
  });

  it("builds chapters and numbered topics from the book's sections, without duplicates, and notes read it by section", async () => {
    const db = openDatabase(":memory:");
    seedIfEmpty(db);
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-econ-"));
    dirs.push(dataDir);
    const app = createApp({ db, dataDir, now: () => NOW, ai: createRegistry([]) });
    const econ = db.$client.prepare("select id from courses where name = 'Economics'").get() as { id: number };
    const [doc] = db
      .insert(documents)
      .values({ courseId: econ.id, title: "Principles of Economics", kind: "textbook", mime: "application/pdf", size: 1, sha256: "x", pageCount: 5, textStatus: "extracted" })
      .returning()
      .all();
    const pages: [string, string, string][] = [
      ["33", "Chapter 1 · The Scope and Method of Economics", "Intro"],
      ["34", "Chapter 1 · The Scope and Method of Economics › Why Study Economics?", "Opportunity cost is the best alternative given up."],
      ["125", "Chapter 5 · Elasticity › Price Elasticity of Demand", "Price elasticity of demand measures responsiveness of quantity demanded to price."],
      ["127", "Chapter 5 · Elasticity › Calculating Elasticities", "The midpoint formula uses average price and quantity."],
      ["139", "Chapter 5 · Elasticity › Summary & problems", "Problems: calculate the elasticity."],
    ];
    pages.forEach(([label, section, text], i) => db.insert(documentPages).values({ documentId: doc!.id, page: i + 1, label, section, text, origin: "pdf" }).run());
    const call = async <T>(path: string, b: unknown) => {
      const r = await app.request(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
      return { status: r.status, data: (await r.json()) as T };
    };
    const a = await call<{ chapters: number; addedChapters: number; addedTopics: number }>(`/documents/${doc!.id}/outline`, { prefix: "Economics" });
    expect(a.data).toMatchObject({ chapters: 2, addedChapters: 2, addedTopics: 3 });
    const again = await call<{ addedChapters: number; addedTopics: number }>(`/documents/${doc!.id}/outline`, { prefix: "Economics" });
    expect(again.data).toMatchObject({ addedChapters: 0, addedTopics: 0 });
    const ch5 = db.$client.prepare("select id from chapters where title = 'Economics · Ch 5 Elasticity'").get() as { id: number };
    const titles = (db.$client.prepare("select title from topics where chapter_id = ? order by position").all(ch5.id) as { title: string }[]).map((t) => t.title);
    expect(titles).toEqual(["Price Elasticity of Demand (5.1)", "Calculating Elasticities (5.2)"]);

    const g = gatherChapter(db, { courseId: econ.id, chapterId: ch5.id, mode: "full", today: TODAY });
    expect(g.coverage.map((c) => [c.title, c.textbook, c.pages])).toEqual([
      ["Price Elasticity of Demand (5.1)", 1, ["125"]],
      ["Calculating Elasticities (5.2)", 1, ["127"]],
    ]);
    expect(g.sources.find((s) => s.pageLabel === "139")).toBeTruthy(); // chapter exercises used for question types
    expect(g.kinds.filter((k) => k === "worksheet").length).toBe(1);
    expect(courseContext(db, econ.id).join("\n")).toMatch(/ATTEMPT FIRST/);
    expect(courseContext(db, econ.id).join("\n")).toMatch(/SHIFT of a curve|shift of a curve/);
    expect(noteSystemPrompt(courseContext(db, econ.id), subjectOf("Economics"), "full")).toMatch(/Chapter quiz/);

    // The rest of StudyOS works on the new chapters: Exam Tomorrow, flashcards, mistakes.
    const topic5 = (db.$client.prepare("select id from topics where chapter_id = ? order by position").get(ch5.id) as { id: number }).id;
    const plan = await call<{ id: number; blocks: unknown[] }>("/revision/plans", { courseId: econ.id, newExam: { title: "Economics test", date: "2026-11-23" }, chapterIds: [ch5.id], weakTopicIds: [topic5], hours: 2 });
    expect(plan.status).toBe(201);
    expect(plan.data.blocks.length).toBeGreaterThan(0);
    expect((await call("/flashcards", { courseId: econ.id, topicId: topic5, cards: [{ front: "Midpoint formula base?", back: "The average of the two values" }] })).status).toBe(201);
    expect((await call("/mistakes", { courseId: econ.id, topicId: topic5, summary: "Used the initial price as the base instead of the midpoint" })).status).toBe(201);
    const exam = db.$client.prepare("select id from exams where course_id = ?").get(econ.id) as { id: number };
    expect(exam).toBeTruthy();
  });
});
