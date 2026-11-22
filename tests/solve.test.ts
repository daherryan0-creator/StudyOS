/** Guided solving: hint ladder, outcomes and messages (pure), and the API workflow (offline fake model). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { CourseDetail, Mistake, SolveAttempt, SolveFinish, SolveStart, TopicDetail } from "../src/shared/api";
import type { CatalogModel } from "../src/shared/models";
import { createRegistry } from "../src/server/ai/registry";
import type { GenerateRequest, ModelProvider, StreamEvent } from "../src/server/ai/types";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { solveAttempts } from "../src/server/db/schema";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import {
  checkMessage,
  hintMessage,
  needsRetest,
  nextHintLevel,
  problemMessage,
  solveOutcome,
  statusAfterSolve,
} from "../src/shared/solve";

describe("guided solving", () => {
  it("offers hints one level at a time, ending at the full solution", () => {
    expect([0, 1, 2, 3, 4, 9].map(nextHintLevel)).toEqual([1, 2, 3, 4, 4, 4]);
  });

  it("records outcomes from checked answers only", () => {
    expect(solveOutcome({ highestHint: 0, correct: true })).toBe("correct_alone");
    expect(solveOutcome({ highestHint: 2, correct: true })).toBe("correct_with_hints");
    expect(solveOutcome({ highestHint: 4, correct: true })).toBe("correct_after_solution");
    expect(solveOutcome({ highestHint: 1, correct: false })).toBe("incorrect");
    expect(statusAfterSolve("correct_alone")).toBe("reviewing");
    expect(statusAfterSolve("correct_after_solution")).toBe("learning");
    expect(needsRetest("correct_alone")).toBe(false);
    expect(needsRetest("correct_with_hints")).toBe(true);
  });

  it("builds plain student messages that never ask the tutor to solve early", () => {
    expect(problemMessage("Find x if 2x = 6", "")).toMatch(/Don't solve it/);
    expect(problemMessage("Find x", "x = 3?")).toMatch(/My attempt so far:\n\nx = 3\?/);
    expect(hintMessage(1)).toBe("Hint 1 of 3: which idea applies?");
    expect(hintMessage(3, "  got to 2x = 6 ")).toBe("Hint 3 of 3: next step\n\nWhere I am: got to 2x = 6");
    expect(hintMessage(4)).toMatch(/full solution/);
    expect(checkMessage("x = 3")).toMatch(/first wrong step[\s\S]*x = 3$/);
  });
});

// ------------------------------------------------------------------ API
const NOW = new Date(2026, 10, 22, 18, 0, 0);
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
let lastRequest: GenerateRequest | null = null;
let script = "";
let streamed = "";
const local: ModelProvider = {
  id: "ollama",
  label: "Fake local",
  local: true,
  dataFlow: "test",
  status: async () => ({ available: true }),
  async *stream(req): AsyncIterable<StreamEvent> {
    lastRequest = req;
    for (const part of script.match(/.{1,7}/gs) ?? []) yield { type: "text", text: part };
    yield { type: "done", stopReason: "end_turn", model: req.model, usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 } };
  },
};
const LOCAL: CatalogModel = { id: "local", provider: "ollama", label: "Local test", role: "test", vision: false, price: null };
// An original A-Level problem: orbital speed from surface g (g0 = 9.81 N/kg, R = 6400 km, h = 400 km).
const QUESTION =
  "A satellite moves in a circular orbit 400 km above the Earth's surface. Taking g at the surface as 9.81 N kg⁻¹ and the Earth's radius as 6400 km, calculate its orbital speed. [3]";
const WITH_REF = `${QUESTION}\n<answer part="" kind="numeric" value="7.69 km/s" sf="3" check="expr: sqrt(9.81 m/s^2 * (6400 km)^2 / (6800 km))"/>`;

describe("guided solving workflow", () => {
  let app: ReturnType<typeof createApp>;
  let db: ReturnType<typeof openDatabase>;
  let topicId = 0;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (text.startsWith("data:")) streamed = text;
    return { status: res.status, data: (text && !text.startsWith("data:") ? JSON.parse(text) : text) as T };
  };
  const topic = async () => (await call<TopicDetail>("GET", `/topics/${topicId}`)).data;
  const mistakes = async () => (await call<Mistake[]>("GET", "/mistakes?status=all")).data;

  beforeEach(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-solve-"));
    dirs.push(dataDir);
    db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    lastRequest = null;
    script = WITH_REF;
    app = createApp({ db, dataDir, now: () => NOW, ai: createRegistry([local], [LOCAL]) });
    await call("PUT", "/ai/default-model", { model: "local" });
    topicId = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[1]!.topics[0]!.id;
  });

  async function generated() {
    const r = (await call<SolveStart>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: r.draft });
    return r;
  }

  it("keeps the tutor's reference answer hidden: not streamed, not stored in the message, not sent to the browser", async () => {
    const r = await generated();
    expect(lastRequest!.system).toMatch(/REFERENCE ANSWERS \(hidden from the student\)/);
    expect(streamed).not.toMatch(/<answer|7\.69/);
    const conv = (await call<{ messages: { content: string }[] }>("GET", `/conversations/${r.conversationId}`)).data;
    expect(conv.messages.at(-1)!.content).toBe(QUESTION);
    const a = (await call<SolveAttempt>("GET", `/solve/by-conversation/${r.conversationId}`)).data;
    expect(a.expectedParts).toEqual([""]);
    expect(a.references).toEqual([]);
    expect(JSON.stringify(a)).not.toMatch(/7\.69/);
  });

  it("a correct independent answer is verified by calculation and raises the topic; two days make it confident", async () => {
    const r = await generated();
    const f = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "7.7 × 10^3 m s⁻¹" } })).data;
    expect(f).toMatchObject({ status: "finished", verdict: "correct", outcome: "correct_alone", evidence: "verified", loggedMistakeId: null });
    expect(f.references[0]).toMatchObject({ value: "7.69 km/s", checked: true });
    expect((await topic()).status).toBe("reviewing");
    // Same day again: still not "confident".
    const r2 = await generated();
    await call("POST", `/solve/${r2.attempt.id}/submit`, { answers: { "": "7690 m/s" } });
    expect((await topic()).status).toBe("reviewing");
    // Another day.
    db.update(solveAttempts).set({ finishedAt: "2026-11-20T10:00:00.000Z" }).where(eq(solveAttempts.id, r2.attempt.id)).run();
    const r3 = await generated();
    await call("POST", `/solve/${r3.attempt.id}/submit`, { answers: { "": "7.69 km/s" } });
    expect((await topic()).status).toBe("confident");
  });

  it("a verified wrong answer is incorrect and goes into the notebook; hints don't count as independent", async () => {
    const r = await generated();
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: "Hint 1 of 3", hintLevel: 1 });
    expect(lastRequest!.messages.at(-1)!.content).toMatch(/\[HINT LEVEL 1\]/);
    const f = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "31.4 km/s" } })).data;
    expect(f).toMatchObject({ verdict: "incorrect", outcome: "incorrect" });
    expect(f.verification[0]!.reasons.join(" ")).toMatch(/doesn't match/);
    expect((await mistakes()).find((m) => m.id === f.loggedMistakeId)?.origin).toBe("solve");
    expect((await topic()).status).toBe("learning");

    const h = await generated();
    await call("POST", `/conversations/${h.conversationId}/messages`, { content: "Hint 2", hintLevel: 2 });
    const fh = (await call<SolveFinish>("POST", `/solve/${h.attempt.id}/submit`, { answers: { "": "7.69 km/s" } })).data;
    expect(fh.outcome).toBe("correct_with_hints");
    expect((await topic()).status).toBe("learning");
  });

  it("doesn't add a vague notebook entry when the tutor already logged the precise misconception", async () => {
    const r = await generated();
    script = 'The first wrong step is using the height as r.\n<mistake topic="Orbits">You use the height above the surface instead of the distance from the centre.</mistake>';
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: "Check: v = 8.00e3 m/s", check: true });
    const f = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "31.4 km/s" } })).data;
    const all = await mistakes();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ origin: "tutor", id: f.loggedMistakeId });
    // Without a topic, a generic entry names the chapter.
    script = WITH_REF;
    const g = await call<SolveStart>("POST", "/solve", { courseId: 7, chapterId: (await call<CourseDetail>("GET", "/courses/7")).data.chapters[1]!.id, source: "generated" });
    await call("POST", `/conversations/${g.data.conversationId}/messages`, { content: g.data.draft });
    const f2 = (await call<SolveFinish>("POST", `/solve/${g.data.attempt.id}/submit`, { answers: { "": "31.4 km/s" } })).data;
    expect((await mistakes()).find((m) => m.id === f2.loggedMistakeId)?.summary).toMatch(/^Incorrect answer: an original question on (?!this topic)/);
  });

  it("uncertain checks wait for the student's review with no consequences until then", async () => {
    script = QUESTION; // the tutor recorded no reference
    const r = await generated();
    const f = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "7.69 km/s" } })).data;
    expect(f).toMatchObject({ status: "review", verdict: "review", outcome: null });
    expect(f.verification[0]!.reasons[0]).toMatch(/no reference answer/);
    expect(await mistakes()).toHaveLength(0);
    expect((await topic()).status).toBe("not_started");
    const done = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/review`, { correct: true })).data;
    expect(done).toMatchObject({ status: "finished", outcome: "correct_alone", evidence: "reviewed" });
    expect((await call("POST", `/solve/${r.attempt.id}/review`, { correct: true })).status).toBe(409);
  });

  it("the student's answer key is trusted over the tutor's reference", async () => {
    const r = await generated();
    const f = (await call<SolveFinish>("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "7.7 km/s" }, answerKey: { "": "7.70 km/s" } })).data;
    expect(f).toMatchObject({ verdict: "correct" });
    expect(f.references[0]).toMatchObject({ source: "student", value: "7.70 km/s" });
  });

  it("leaving or discarding an attempt has no effect at all", async () => {
    const r = await generated();
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: "Hint 1", hintLevel: 1 });
    // Leaving: nothing happens, the attempt stays active.
    expect((await call<SolveAttempt[]>("GET", "/solve")).data[0]).toMatchObject({ status: "active", outcome: null });
    const ab = (await call<SolveAttempt>("POST", `/solve/${r.attempt.id}/abandon`)).data;
    expect(ab).toMatchObject({ status: "abandoned", outcome: null });
    expect(await mistakes()).toHaveLength(0);
    expect((await topic()).status).toBe("not_started");
    expect((await call("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "1 m/s" } })).status).toBe(409);
  });

  it("validates input", async () => {
    expect((await call("POST", "/solve", { courseId: 7, source: "own", problem: "" })).status).toBe(400);
    expect((await call("POST", "/solve", { courseId: 7, source: "generated" })).status).toBe(400);
    expect((await call("POST", "/solve", { courseId: 1, topicId, source: "generated" })).status).toBe(400);
    const r = await generated();
    expect((await call("POST", `/solve/${r.attempt.id}/submit`, { answers: { "": "  " } })).status).toBe(400);
  });
});
