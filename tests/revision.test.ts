/**
 * Exam Tomorrow: scheduler (pure) and the plan workflow through the API.
 * No AI provider is involved: starting a block only opens a tutor conversation.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { RevisionPlan, RevisionStart, TopicDetail } from "../src/shared/api";
import { applyFeedback, buildSchedule, fitToTime, unitWeight, type RevisionUnit } from "../src/shared/revision";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { conversations } from "../src/server/db/schema";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import { buildSystemPrompt } from "../src/server/tutor";

const NOW = new Date(2026, 10, 22, 18, 0, 0);
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const unit = (key: string, weight: number, weak = false): RevisionUnit => ({
  key,
  label: key,
  chapterId: null,
  topicId: null,
  weak,
  weight,
});
const todoMinutes = (blocks: { status: string; minutes: number }[]) =>
  blocks.filter((b) => b.status === "todo").reduce((n, b) => n + b.minutes, 0);

describe("scheduler", () => {
  it("puts understanding before practice, weakest first, and fits the time", () => {
    const weakW = unitWeight({ weak: true, statuses: ["learning"], openMistakes: 1 });
    const s = buildSchedule([unit("easy", 0.3), unit("weak", weakW, true), unit("mid", 1)], 180, 3);
    const live = s.filter((b) => b.status === "todo");
    expect(todoMinutes(s)).toBeLessThanOrEqual(180);
    expect(live[0]).toMatchObject({ unitKey: "weak", phase: "understand" });
    expect(live[1]).toMatchObject({ unitKey: "weak", phase: "practice", guided: true });
    for (const k of ["weak", "mid", "easy"]) {
      const u = live.findIndex((b) => b.unitKey === k && b.phase === "understand");
      const p = live.findIndex((b) => b.unitKey === k && b.phase === "practice");
      if (p >= 0) expect(u).toBeLessThan(p);
    }
    expect(live.at(-2)?.phase).toBe("mistakes");
    expect(live.at(-1)?.phase).toBe("final_review");
  });

  it("lists units it has no time for instead of silently dropping them", () => {
    const s = buildSchedule([unit("a", 2), unit("b", 1), unit("c", 0.5), unit("d", 0.2)], 45, 0);
    expect(s.filter((b) => b.status === "skipped").map((b) => b.unitKey)).toEqual(["c", "d"]);
    expect(todoMinutes(s)).toBeLessThanOrEqual(45);
  });

  it("adapts: low confidence adds a re-learn block and makes practice guided; 5 shortens", () => {
    const s = buildSchedule([unit("x", 1), unit("y", 1)], 200, 0);
    const low = applyFeedback(s, 0, 2, 180);
    expect(low[0]).toMatchObject({ status: "done", confidence: 2 });
    expect(low[1]).toMatchObject({ unitKey: "x", phase: "understand", status: "todo", minutes: 15 });
    expect(low[1]!.reason).toMatch(/Shaky/);
    expect(low.find((b) => b.unitKey === "x" && b.phase === "practice")?.guided).toBe(true);

    const before = s.find((b) => b.unitKey === "x" && b.phase === "practice")!.minutes;
    const high = applyFeedback(s, 0, 5, 180);
    expect(high.find((b) => b.unitKey === "x" && b.phase === "practice")!.minutes).toBeLessThan(before);
  });

  it("re-fits to less time, then brings skipped blocks back when time is added", () => {
    const s = buildSchedule([unit("x", 1), unit("y", 1), unit("z", 1)], 240, 0);
    const tight = fitToTime(s, 60);
    expect(todoMinutes(tight)).toBeLessThanOrEqual(60);
    expect(tight.some((b) => b.status === "skipped")).toBe(true);
    expect(fitToTime(tight, 240).filter((b) => b.status === "skipped")).toHaveLength(0);
  });
});

describe("Exam Tomorrow workflow", () => {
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

  beforeEach(() => {
    const dataDir = mkdtempSync(join(tmpdir(), "studyos-rev-"));
    dirs.push(dataDir);
    db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    app = createApp({ db, dataDir, now: () => NOW });
  });

  async function newPlan() {
    const course = (await call<{ chapters: { id: number; topics: { id: number }[] }[] }>("GET", "/courses/6")).data;
    const [a, b] = course.chapters;
    return call<RevisionPlan>("POST", "/revision/plans", {
      courseId: 6,
      newExam: { title: "P3 mock", date: "2026-11-23" },
      chapterIds: [a!.id, b!.id],
      weakTopicIds: [a!.topics[0]!.id],
      weakNotes: ["Modulus inequalities"],
      hours: 3,
      goals: "Understand the methods, not memorise them",
    });
  }

  it("creates a plan and an exam from course, chapters, hours, weak spots and goals", async () => {
    const r = await newPlan();
    expect(r.status).toBe(201);
    const p = r.data;
    expect(p).toMatchObject({ title: "P3 mock", examDate: "2026-11-23", daysToExam: 1, minutesAvailable: 180, status: "active" });
    expect(p.chapters).toHaveLength(2);
    expect(p.weakNotes).toEqual(["Modulus inequalities"]);
    expect(p.goals).toMatch(/Understand/);
    expect(p.blocks[0]!.phase).toBe("understand");
    expect(todoMinutes(p.blocks)).toBeLessThanOrEqual(180);
    const exams = (await call<{ title: string; coverage: { total: number } }[]>("GET", "/exams")).data;
    expect(exams.find((e) => e.title === "P3 mock")?.coverage.total).toBeGreaterThan(0);
    expect((await call("POST", "/revision/plans", { courseId: 6, chapterIds: [], hours: 2 })).status).toBe(400);
  });

  it("starts a block as a focused tutor conversation with exam context (nothing sent)", async () => {
    const p = (await newPlan()).data;
    const first = p.blocks[0]!;
    const s = (await call<RevisionStart>("POST", `/revision/blocks/${first.id}/start`)).data;
    expect(s.draft).toMatch(/understand/i);
    const conv = db.select().from(conversations).where(eq(conversations.id, s.conversationId)).get()!;
    expect(conv.mode).toBe("explain");
    const prompt = buildSystemPrompt(db, conv, conv.mode);
    expect(prompt).toMatch(/EXAM TOMORROW SESSION: revising for "P3 mock"/);
    expect(prompt).toMatch(/UNDERSTAND FIRST/);
    expect(prompt).toMatch(/Cambridge exam style/);
    expect((await call<RevisionStart>("POST", `/revision/blocks/${first.id}/start`)).data.conversationId).toBe(s.conversationId);
  });

  it("adapts after a shaky block, saves progress, and re-fits to the time left", async () => {
    const p = (await newPlan()).data;
    const first = p.blocks[0]!;
    const after = (await call<RevisionPlan>("POST", `/revision/blocks/${first.id}/complete`, { confidence: 2, minutesSpent: 30 })).data;
    expect(after.blocks[0]).toMatchObject({ id: first.id, status: "done", confidence: 2, minutes: 30 });
    expect(after.blocks[1]).toMatchObject({ phase: "understand", unitKey: first.unitKey, status: "todo" });
    expect(after.blocks[1]!.id).not.toBe(first.id);
    expect(after.minutesLeft).toBe(150);
    const topic = (await call<TopicDetail>("GET", `/topics/${first.topicId}`)).data;
    expect(topic.status).toBe("learning");
    expect(topic.sessions[0]?.minutes).toBe(30);
    const tight = (await call<RevisionPlan>("PUT", `/revision/plans/${p.id}/time`, { hoursLeft: 1 })).data;
    expect(todoMinutes(tight.blocks)).toBeLessThanOrEqual(60);
    expect((await call("POST", `/revision/blocks/${first.id}/complete`, { confidence: 4 })).status).toBe(409);
  });

  it("self-rated confidence never counts as mastery: even 'Could teach it' leaves the topic at learning", async () => {
    const p = (await newPlan()).data;
    const practice = p.blocks.find((b) => b.phase === "practice" && b.topicId)!;
    await call("POST", `/revision/blocks/${practice.id}/complete`, { confidence: 5, minutesSpent: 20 });
    expect((await call<TopicDetail>("GET", `/topics/${practice.topicId}`)).data.status).toBe("learning");
  });

  it("finishes when nothing is left; deleting the plan keeps the exam", async () => {
    let p = (await newPlan()).data;
    for (let next = p.blocks.find((b) => b.status === "todo"); next; next = p.blocks.find((b) => b.status === "todo"))
      p = (await call<RevisionPlan>("POST", `/revision/blocks/${next.id}/skip`)).data;
    expect(p.blocks.every((b) => b.status !== "todo")).toBe(true);
    expect(p.status).toBe("finished");
    expect((await call("DELETE", `/revision/plans/${p.id}`)).status).toBe(204);
    expect((await call<{ title: string }[]>("GET", "/exams")).data.some((e) => e.title === "P3 mock")).toBe(true);
  });
});
