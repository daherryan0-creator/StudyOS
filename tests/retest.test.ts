/** Mistake retests: scoring (pure) and the API flow through Guided Solve (offline fake model). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { CourseDetail, Mistake, RetestStart, SolveAttempt, SolveFinish } from "../src/shared/api";
import type { CatalogModel } from "../src/shared/models";
import { createRegistry } from "../src/server/ai/registry";
import type { GenerateRequest, ModelProvider, StreamEvent } from "../src/server/ai/types";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import { applyRetest, mistakeFromSolve, retestDraft, retestPassed } from "../src/shared/retest";

const TODAY = "2026-11-22";
const NOW = new Date(2026, 10, 22, 18, 0, 0);
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("retest scoring", () => {
  it("two independent passes on different days resolve; a same-day second pass doesn't count", () => {
    const p1 = applyRetest({ reviewCount: 0, streak: 0, lastPassOn: null }, "correct_alone", TODAY);
    expect(p1).toMatchObject({ reviewCount: 1, streak: 1, nextReviewOn: "2026-11-25", lastResult: "pass", resolve: false, lastPassOn: TODAY });
    const same = applyRetest(p1, "correct_alone", TODAY);
    expect(same).toMatchObject({ streak: 1, resolve: false, sameDay: true });
    const p2 = applyRetest(p1, "correct_alone", "2026-11-25");
    expect(p2).toMatchObject({ streak: 2, resolve: true, nextReviewOn: "2026-12-02" });
  });

  it("an incorrect answer is a failure and an occurrence; needing help just resets the streak", () => {
    const p1 = applyRetest({ reviewCount: 0, streak: 0, lastPassOn: null }, "correct_alone", TODAY);
    expect(applyRetest(p1, "incorrect", TODAY)).toMatchObject({ streak: 0, reviewCount: 0, nextReviewOn: "2026-11-23", lastResult: "fail", countsAsOccurrence: true });
    expect(applyRetest(p1, "correct_with_hints", TODAY)).toMatchObject({ streak: 0, lastResult: "assisted", countsAsOccurrence: false });
    expect(retestPassed("correct_alone")).toBe(true);
    expect(retestPassed("correct_with_hints")).toBe(false);
  });

  it("drafts a targeted question request and turns non-independent solves into notebook entries", () => {
    const d = retestDraft("You forget to square r", "Gravitational fields");
    expect(d).toMatch(/Retest my mistake in Gravitational fields: "You forget to square r"/);
    expect(d).toMatch(/Don't mention the mistake/);
    expect(mistakeFromSolve({ outcome: "correct_alone", note: "", problem: "x", subject: "" })).toBeNull();
    expect(mistakeFromSolve({ outcome: "correct_with_hints", note: "", problem: "Find v\nmore", subject: "Orbits" })?.summary).toBe(
      "Needed hints: Find v",
    );
    expect(mistakeFromSolve({ outcome: "incorrect", note: "Forgot to add Earth's radius", problem: "", subject: "Orbits" })?.summary).toBe(
      "Forgot to add Earth's radius",
    );
  });
});

let lastRequest: GenerateRequest | null = null;
let clock = NOW;
// Original question: g at the surface of a planet with twice Earth's radius and the same density -> 2 × 9.81 N/kg.
const REPLY =
  'A planet has the same mean density as the Earth but twice its radius. Taking g at the Earth\'s surface as 9.81 N kg⁻¹, find g at the planet\'s surface. [3]\n<answer part="" kind="numeric" value="19.6 N/kg" sf="3" check="expr: 2 * 9.81 N/kg"/>';
const local: ModelProvider = {
  id: "ollama",
  label: "Fake local",
  local: true,
  dataFlow: "test",
  status: async () => ({ available: true }),
  async *stream(req): AsyncIterable<StreamEvent> {
    lastRequest = req;
    yield { type: "text", text: REPLY };
    yield { type: "done", stopReason: "end_turn", model: req.model, usage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 } };
  },
};
const LOCAL: CatalogModel = { id: "local", provider: "ollama", label: "Local test", role: "test", vision: false, price: null };

describe("retest workflow", () => {
  let app: ReturnType<typeof createApp>;
  let topicId = 0;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: (text && !text.startsWith("data:") ? JSON.parse(text) : text) as T };
  };
  const mistake = async (id: number) => (await call<Mistake[]>("GET", "/mistakes?status=all")).data.find((m) => m.id === id)!;
  /** Start a retest, let the tutor set the question, submit an answer (with optional hints first). */
  async function retest(id: number, answer: string, hints = 0) {
    const r = (await call<RetestStart>("POST", `/mistakes/${id}/retest`)).data;
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: r.draft });
    for (let i = 1; i <= hints; i++) await call("POST", `/conversations/${r.conversationId}/messages`, { content: "hint", hintLevel: i });
    return { start: r, result: (await call<SolveFinish>("POST", `/solve/${r.attemptId}/submit`, { answers: { "": answer } })).data };
  }

  beforeEach(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-retest-"));
    dirs.push(dataDir);
    const db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    lastRequest = null;
    clock = NOW;
    app = createApp({ db, dataDir, now: () => clock, ai: createRegistry([local], [LOCAL]) });
    await call("PUT", "/ai/default-model", { model: "local" });
    topicId = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[1]!.topics[0]!.id;
  });

  it("only checked, independent answers count; two passes must be on different days", async () => {
    const m = (await call<Mistake>("POST", "/mistakes", { courseId: 7, topicId, summary: "You use r instead of R + h" })).data;
    expect(m).toMatchObject({ streak: 0, lastResult: null, activeRetest: null });

    // Opening a retest and reading the question changes nothing.
    const opened = (await call<RetestStart>("POST", `/mistakes/${m.id}/retest`)).data;
    expect(lastRequest).toBeNull();
    expect((await mistake(m.id)).activeRetest?.attemptId).toBe(opened.attemptId);
    await call("POST", `/conversations/${opened.conversationId}/messages`, { content: opened.draft });
    expect(lastRequest!.system).toMatch(/RETEST of a recorded misconception: "You use r instead of R \+ h"/);
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: null });

    const p1 = (await call<SolveFinish>("POST", `/solve/${opened.attemptId}/submit`, { answers: { "": "19.6 N kg^-1" } })).data;
    expect(p1.retest).toMatchObject({ result: "pass", resolved: false, sameDay: false });
    expect(await mistake(m.id)).toMatchObject({ streak: 1, lastResult: "pass", lastPassOn: "2026-11-22", status: "open" });

    // A second pass the same day is kept but doesn't resolve it.
    const same = (await retest(m.id, "19.62 N/kg")).result;
    expect(same.retest).toMatchObject({ result: "pass", sameDay: true, resolved: false });
    expect(await mistake(m.id)).toMatchObject({ streak: 1, status: "open" });

    // Two days later, an independent pass resolves it.
    clock = new Date(2026, 10, 24, 18, 0, 0);
    const p2 = (await retest(m.id, "1.96 × 10^1 N/kg")).result;
    expect(p2.retest).toMatchObject({ result: "pass", resolved: true });
    expect(await mistake(m.id)).toMatchObject({ status: "resolved", streak: 2 });
    expect((await call("POST", `/mistakes/${m.id}/retest`)).status).toBe(409);
  });

  it("an incorrect answer fails (another occurrence); a correct one with hints is not a pass but not a failure either", async () => {
    const m = (await call<Mistake>("POST", "/mistakes", { courseId: 7, topicId, summary: "You forget the radius doubles the volume eightfold" })).data;
    const wrong = (await retest(m.id, "39.2 N/kg")).result; // a classic slip: scaling with r^2
    expect(wrong).toMatchObject({ verdict: "incorrect", outcome: "incorrect" });
    expect(wrong.retest).toMatchObject({ result: "fail", nextReviewOn: "2026-11-23" });
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: "fail", occurrences: 2 });

    const helped = (await retest(m.id, "19.6 N/kg", 1)).result;
    expect(helped.outcome).toBe("correct_with_hints");
    expect(helped.retest).toMatchObject({ result: "assisted" });
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: "assisted", occurrences: 2 });
  });

  it("an unchecked disagreement is flagged for review, and an abandoned retest has no effect", async () => {
    const m = (await call<Mistake>("POST", "/mistakes", { courseId: 7, topicId, summary: "Unit slips" })).data;
    const flagged = (await retest(m.id, "19.6")).result; // no unit
    expect(flagged).toMatchObject({ status: "review", retest: null });
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: null, occurrences: 1 });

    await call("POST", `/solve/${flagged.id}/abandon`);
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: null, occurrences: 1, activeRetest: null });

    // Deleting a mistake keeps its retest attempts (they just lose the link).
    expect((await call("DELETE", `/mistakes/${m.id}`)).status).toBe(204);
    const attempts = (await call<SolveAttempt[]>("GET", "/solve")).data;
    expect(attempts.every((a) => a.mistakeId === null)).toBe(true);
  });

  it("a guided solve that wasn't independent goes into the notebook; an independent one doesn't", async () => {
    const s = (await call<{ attempt: SolveAttempt; conversationId: number; draft: string }>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    await call("POST", `/conversations/${s.conversationId}/messages`, { content: s.draft });
    const f = (await call<SolveFinish>("POST", `/solve/${s.attempt.id}/submit`, { answers: { "": "9.81 N/kg" }, note: "Forgot density stays the same" })).data;
    expect(f.retest).toBeNull();
    expect(await mistake(f.loggedMistakeId!)).toMatchObject({ origin: "solve", summary: "Forgot density stays the same", nextReviewOn: "2026-11-23" });

    const ok = (await call<{ attempt: SolveAttempt; conversationId: number; draft: string }>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    await call("POST", `/conversations/${ok.conversationId}/messages`, { content: ok.draft });
    expect((await call<SolveFinish>("POST", `/solve/${ok.attempt.id}/submit`, { answers: { "": "19.6 N/kg" } })).data.loggedMistakeId).toBeNull();
  });
});
