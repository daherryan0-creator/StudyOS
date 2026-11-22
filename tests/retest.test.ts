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
  it("passes move up the ladder and two in a row resolve; a fail resets to tomorrow", () => {
    const p1 = applyRetest({ reviewCount: 0, streak: 0 }, true, TODAY);
    expect(p1).toMatchObject({ reviewCount: 1, streak: 1, nextReviewOn: "2026-11-25", lastResult: "pass", resolve: false });
    const p2 = applyRetest(p1, true, "2026-11-25");
    expect(p2).toMatchObject({ streak: 2, resolve: true, nextReviewOn: "2026-12-02" });
    const f = applyRetest(p1, false, TODAY);
    expect(f).toMatchObject({ reviewCount: 0, streak: 0, nextReviewOn: "2026-11-23", lastResult: "fail", resolve: false });
    expect(retestPassed("solved_alone")).toBe(true);
    expect(retestPassed("solved_with_hints")).toBe(false);
  });

  it("drafts a targeted question request and turns weak solves into notebook entries", () => {
    const d = retestDraft("You forget to square r", "Gravitational fields");
    expect(d).toMatch(/Retest my mistake in Gravitational fields: "You forget to square r"/);
    expect(d).toMatch(/Don't mention the mistake/);
    expect(mistakeFromSolve({ outcome: "solved_alone", note: "", problem: "x", subject: "" })).toBeNull();
    expect(mistakeFromSolve({ outcome: "solved_with_hints", note: "", problem: "Find v\nmore", subject: "Orbits" })?.summary).toBe(
      "Couldn't solve unaided (needed hints): Find v",
    );
    expect(mistakeFromSolve({ outcome: "gave_up", note: "Forgot to add Earth's radius", problem: "", subject: "Orbits" })?.summary).toBe(
      "Forgot to add Earth's radius",
    );
  });
});

let lastRequest: GenerateRequest | null = null;
const local: ModelProvider = {
  id: "ollama",
  label: "Fake local",
  local: true,
  dataFlow: "test",
  status: async () => ({ available: true }),
  async *stream(req): AsyncIterable<StreamEvent> {
    lastRequest = req;
    yield { type: "text", text: "A planet has twice Earth's radius. Find g at its surface. [3]" };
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

  beforeEach(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-retest-"));
    dirs.push(dataDir);
    const db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    lastRequest = null;
    app = createApp({ db, dataDir, now: () => NOW, ai: createRegistry([local], [LOCAL]) });
    await call("PUT", "/ai/default-model", { model: "local" });
    topicId = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[1]!.topics[0]!.id;
  });

  it("retests a mistake with a targeted question; two unaided passes resolve it, a hinted one resets it", async () => {
    const m = (await call<Mistake>("POST", "/mistakes", { courseId: 7, topicId, summary: "You forget to square r in g = GM/r^2" })).data;
    expect(m).toMatchObject({ streak: 0, lastResult: null, activeRetest: null });

    const r = await call<RetestStart>("POST", `/mistakes/${m.id}/retest`);
    expect(r.status).toBe(201);
    expect(r.data.draft).toMatch(/Retest my mistake/);
    expect(lastRequest).toBeNull(); // nothing sent yet
    expect((await mistake(m.id)).activeRetest?.attemptId).toBe(r.data.attemptId);
    expect((await call<RetestStart>("POST", `/mistakes/${m.id}/retest`)).data.attemptId).toBe(r.data.attemptId); // reused

    await call("POST", `/conversations/${r.data.conversationId}/messages`, { content: r.data.draft });
    expect(lastRequest!.system).toMatch(/RETEST of a recorded misconception: "You forget to square r/);
    const pass1 = (await call<SolveFinish>("POST", `/solve/${r.data.attemptId}/finish`, { correct: true })).data;
    expect(pass1.retest).toMatchObject({ passed: true, resolved: false, nextReviewOn: "2026-11-25" });
    expect(await mistake(m.id)).toMatchObject({ streak: 1, lastResult: "pass", status: "open", activeRetest: null });

    // Second retest with a hint: not a pass, streak resets, due tomorrow.
    const r2 = (await call<RetestStart>("POST", `/mistakes/${m.id}/retest`)).data;
    await call("POST", `/conversations/${r2.conversationId}/messages`, { content: r2.draft });
    await call("POST", `/conversations/${r2.conversationId}/messages`, { content: "Hint 1 of 3", hintLevel: 1 });
    const fail = (await call<SolveFinish>("POST", `/solve/${r2.attemptId}/finish`, { correct: true })).data;
    expect(fail.retest).toMatchObject({ passed: false, nextReviewOn: "2026-11-23" });
    expect(await mistake(m.id)).toMatchObject({ streak: 0, lastResult: "fail", occurrences: 2 });

    for (let i = 0; i < 2; i++) {
      const rr = (await call<RetestStart>("POST", `/mistakes/${m.id}/retest`)).data;
      await call("POST", `/solve/${rr.attemptId}/finish`, { correct: true });
    }
    expect(await mistake(m.id)).toMatchObject({ status: "resolved", streak: 2 });
    expect((await call("POST", `/mistakes/${m.id}/retest`)).status).toBe(409);
    await call("PATCH", `/mistakes/${m.id}`, { status: "open" });
    expect(await mistake(m.id)).toMatchObject({ status: "open", streak: 0, due: true });

    // Deleting a mistake keeps its retest attempts (they just lose the link).
    expect((await call("DELETE", `/mistakes/${m.id}`)).status).toBe(204);
    const attempts = (await call<SolveAttempt[]>("GET", "/solve")).data;
    expect(attempts).toHaveLength(4);
    expect(attempts.every((a) => a.mistakeId === null)).toBe(true);
  });

  it("a guided solve that wasn't unaided goes into the notebook; an unaided one doesn't", async () => {
    const s = (await call<{ attempt: SolveAttempt }>("POST", "/solve", { courseId: 7, topicId, source: "own", problem: "Find the orbital speed at 400 km." })).data;
    const f = (await call<SolveFinish>("POST", `/solve/${s.attempt.id}/finish`, { correct: false, note: "Forgot to add Earth's radius" })).data;
    expect(f.retest).toBeNull();
    const logged = await mistake(f.loggedMistakeId!);
    expect(logged).toMatchObject({ origin: "solve", summary: "Forgot to add Earth's radius", nextReviewOn: "2026-11-23", topic: { id: topicId } });

    const ok = (await call<{ attempt: SolveAttempt }>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    expect((await call<SolveFinish>("POST", `/solve/${ok.attempt.id}/finish`, { correct: true })).data.loggedMistakeId).toBeNull();
  });
});
