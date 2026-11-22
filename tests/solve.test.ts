/** Guided solving: hint ladder, outcomes and messages (pure), and the API workflow (offline fake model). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { CourseDetail, SolveAttempt, SolveStart, TopicDetail } from "../src/shared/api";
import type { CatalogModel } from "../src/shared/models";
import { createRegistry } from "../src/server/ai/registry";
import type { GenerateRequest, ModelProvider, StreamEvent } from "../src/server/ai/types";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { conversations } from "../src/server/db/schema";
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

  it("records outcomes honestly", () => {
    expect(solveOutcome({ highestHint: 0, correct: true })).toBe("solved_alone");
    expect(solveOutcome({ highestHint: 2, correct: true })).toBe("solved_with_hints");
    expect(solveOutcome({ highestHint: 4, correct: true })).toBe("solution_shown");
    expect(solveOutcome({ highestHint: 1, correct: false })).toBe("gave_up");
    expect(statusAfterSolve("solved_alone")).toBe("reviewing");
    expect(statusAfterSolve("solution_shown")).toBe("learning");
    expect(statusAfterSolve("gave_up")).toBeNull();
    expect(needsRetest("solved_alone")).toBe(false);
    expect(needsRetest("solved_with_hints")).toBe(true);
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
const local: ModelProvider = {
  id: "ollama",
  label: "Fake local",
  local: true,
  dataFlow: "test",
  status: async () => ({ available: true }),
  async *stream(req): AsyncIterable<StreamEvent> {
    lastRequest = req;
    yield { type: "text", text: "Think about which law links force and acceleration." };
    yield { type: "done", stopReason: "end_turn", model: req.model, usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 } };
  },
};
const LOCAL: CatalogModel = { id: "local", provider: "ollama", label: "Local test", role: "test", vision: false, price: null };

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
    return { status: res.status, data: (text && !text.startsWith("data:") && !text.startsWith("event:") ? JSON.parse(text) : text) as T };
  };

  beforeEach(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-solve-"));
    dirs.push(dataDir);
    db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    lastRequest = null;
    app = createApp({ db, dataDir, now: () => NOW, ai: createRegistry([local], [LOCAL]) });
    await call("PUT", "/ai/default-model", { model: "local" });
    topicId = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[1]!.topics[0]!.id;
  });

  it("starts the student's own problem without sending anything, then counts hints and checks", async () => {
    const r = await call<SolveStart>("POST", "/solve", { courseId: 7, topicId, source: "own", problem: "A 2 kg box accelerates at 3 m/s². Find the force.", attempt: "" });
    expect(r.status).toBe(201);
    expect(r.data.draft).toMatch(/Don't solve it/);
    expect(r.data.attempt).toMatchObject({ source: "own", status: "active", highestHint: 0, hints: 0, outcome: null });
    expect(lastRequest).toBeNull();
    const conv = db.select().from(conversations).where(eq(conversations.id, r.data.conversationId)).get()!;
    expect(conv.mode).toBe("guided");

    expect((await call("POST", `/conversations/${conv.id}/messages`, { content: r.data.draft })).status).toBe(200);
    expect(lastRequest!.system).toMatch(/GUIDED SOLVE SESSION/);
    expect(lastRequest!.system).toMatch(/student's own problem/);
    await call("POST", `/conversations/${conv.id}/messages`, { content: "Hint 2 of 3: help me set it up", hintLevel: 2 });
    const sent = lastRequest!.messages.at(-1)!.content;
    expect(sent).toMatch(/\[HINT LEVEL 2\] HINT LEVEL 2: help set the problem up/);
    expect(sent).not.toMatch(/REVEAL_FULL_SOLUTION/);
    await call("POST", `/conversations/${conv.id}/messages`, { content: "Check: F = 6 N", check: true });
    const a = (await call<SolveAttempt>("GET", `/solve/by-conversation/${conv.id}`)).data;
    expect(a).toMatchObject({ highestHint: 2, hints: 1, checks: 1 });

    const done = (await call<SolveAttempt>("POST", `/solve/${a.id}/finish`, { correct: true })).data;
    expect(done).toMatchObject({ status: "finished", outcome: "solved_with_hints" });
    expect((await call<TopicDetail>("GET", `/topics/${topicId}`)).data.status).toBe("learning");
    expect((await call("POST", `/solve/${a.id}/finish`, { correct: true })).status).toBe(409);
    // A finished attempt no longer shapes the tutor prompt.
    await call("POST", `/conversations/${conv.id}/messages`, { content: "thanks" });
    expect(lastRequest!.system).not.toMatch(/GUIDED SOLVE SESSION/);
  });

  it("asks the tutor for an original question; the full solution counts as shown; an unaided solve raises the topic", async () => {
    const r = (await call<SolveStart>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    expect(r.draft).toMatch(/original exam-style question on/);
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: r.draft });
    expect(lastRequest!.system).toMatch(/set ONE original exam-style question/);
    await call("POST", `/conversations/${r.conversationId}/messages`, { content: "Please show me the full solution.", hintLevel: 4 });
    expect(lastRequest!.messages.at(-1)!.content).toMatch(/REVEAL_FULL_SOLUTION/);
    const shown = (await call<SolveAttempt>("POST", `/solve/${r.attempt.id}/finish`, { correct: true })).data;
    expect(shown.outcome).toBe("solution_shown");

    const own = (await call<SolveStart>("POST", "/solve", { courseId: 7, topicId, source: "generated" })).data;
    expect((await call<SolveAttempt>("POST", `/solve/${own.attempt.id}/finish`, { correct: true })).data.outcome).toBe("solved_alone");
    expect((await call<TopicDetail>("GET", `/topics/${topicId}`)).data.status).toBe("reviewing");
    expect((await call<SolveAttempt[]>("GET", "/solve?courseId=7")).data).toHaveLength(2);
  });

  it("validates input", async () => {
    expect((await call("POST", "/solve", { courseId: 7, source: "own", problem: "" })).status).toBe(400);
    expect((await call("POST", "/solve", { courseId: 7, source: "generated" })).status).toBe(400);
    expect((await call("POST", "/solve", { courseId: 1, topicId, source: "generated" })).status).toBe(400);
  });
});
