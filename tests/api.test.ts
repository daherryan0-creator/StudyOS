import { beforeEach, describe, expect, it } from "vitest";
import type { CourseDetail, CourseSummary, ExamWithCourse, Overview, TopicDetail } from "../src/shared/api";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { backupDatabase } from "../src/server/db/client";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import Database from "better-sqlite3";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pin "today" to 2026-11-21 (local noon, so timezone can't shift the date).
const NOW = new Date(2026, 10, 21, 12, 0, 0);

let app: ReturnType<typeof createApp>;
const TEST_DATA = mkdtempSync(join(tmpdir(), "studyos-test-"));
let db: ReturnType<typeof openDatabase>;

async function call<T = unknown>(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

beforeEach(() => {
  db = openDatabase(":memory:");
  seedIfEmpty(db);
  ensureCambridgePapers(db);
  app = createApp({ db, dataDir: TEST_DATA, now: () => NOW });
});

describe("seed", () => {
  it("creates 5 SABIS and 3 Cambridge courses, Cambridge with outlines", async () => {
    const { data } = await call<CourseSummary[]>("GET", "/courses");
    expect(data.filter((c) => c.curriculum === "sabis").map((c) => c.name)).toEqual([
      "Calculus II",
      "Physics",
      "Chemistry",
      "Economics",
      "English",
    ]);
    const cam = data.filter((c) => c.curriculum === "cambridge");
    expect(cam.map((c) => c.code)).toEqual(["9709", "9702", "9701"]);
    for (const c of cam) expect(c.chapterCount).toBeGreaterThan(10);
    for (const c of data.filter((c) => c.curriculum === "sabis")) expect(c.chapterCount).toBe(0);
  });
});

describe("courses", () => {
  it("creates, updates, archives and deletes", async () => {
    const created = await call<CourseDetail>("POST", "/courses", {
      curriculum: "cambridge",
      name: "Further Mathematics",
      code: "9231",
      color: "violet",
    });
    expect(created.status).toBe(201);
    const id = created.data.id;
    const upd = await call<CourseDetail>("PATCH", `/courses/${id}`, { name: "Further Maths", archived: true });
    expect(upd.data.name).toBe("Further Maths");
    const list = await call<CourseSummary[]>("GET", "/courses");
    expect(list.data.find((c) => c.id === id)).toBeUndefined();
    const all = await call<CourseSummary[]>("GET", "/courses?archived=1");
    expect(all.data.find((c) => c.id === id)?.archived).toBe(true);
    expect((await call("DELETE", `/courses/${id}`)).status).toBe(204);
    expect((await call("GET", `/courses/${id}`)).status).toBe(404);
  });

  it("rejects invalid input with a readable message", async () => {
    const res = await call<{ error: string }>("POST", "/courses", { curriculum: "ib", name: "" });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/curriculum|name/);
  });
});

describe("chapters and topics", () => {
  it("imports an outline, cycles status, reorders and tracks progress", async () => {
    const imp = await call<{ chapters: number; topics: number }>("POST", "/courses/1/outline", {
      text: "Integration\n  - By parts\n  - Substitution\nSeries\n  - Maclaurin",
    });
    expect(imp.data).toMatchObject({ chapters: 2, topics: 3 });

    let course = (await call<CourseDetail>("GET", "/courses/1")).data;
    const [integ, series] = course.chapters;
    expect(integ!.title).toBe("Integration");
    const byParts = integ!.topics[0]!;

    const t = await call<TopicDetail>("PATCH", `/topics/${byParts.id}`, { status: "confident", notes: "$\\int u\\,dv$" });
    expect(t.data.status).toBe("confident");
    expect(t.data.statusChangedAt).toBeTruthy();
    expect(t.data.nextTopicId).toBe(integ!.topics[1]!.id);

    course = (await call<CourseDetail>("GET", "/courses/1")).data;
    expect(course.counts.confident).toBe(1);
    expect(course.mastery).toBeCloseTo(1 / 3);

    await call("PUT", "/courses/1/chapters/order", { ids: [series!.id, integ!.id] });
    course = (await call<CourseDetail>("GET", "/courses/1")).data;
    expect(course.chapters.map((c) => c.title)).toEqual(["Series", "Integration"]);

    // Can't reorder with chapters from another course.
    const bad = await call("PUT", "/courses/1/chapters/order", { ids: [series!.id, 9999] });
    expect(bad.status).toBe(400);

    // Status change is logged in activity.
    const ov = (await call<Overview>("GET", "/overview")).data;
    expect(ov.recent.some((a) => a.kind === "topic_status" && a.data.to === "confident")).toBe(true);
  });

  it("deleting a chapter cascades to its topics", async () => {
    const ch = await call<{ id: number }>("POST", "/courses/2/chapters", { title: "Waves" });
    const tp = await call<{ id: number }>("POST", `/chapters/${ch.data.id}/topics`, { title: "Doppler" });
    expect((await call("DELETE", `/chapters/${ch.data.id}`)).status).toBe(204);
    expect((await call("GET", `/topics/${tp.data.id}`)).status).toBe(404);
  });

  it("stores resources and rejects unsafe URLs", async () => {
    const ch = await call<{ id: number }>("POST", "/courses/2/chapters", { title: "Waves" });
    const tp = await call<{ id: number }>("POST", `/chapters/${ch.data.id}/topics`, { title: "Doppler" });
    expect((await call("POST", `/topics/${tp.data.id}/resources`, { title: "x", url: "javascript:1" })).status).toBe(400);
    const r = await call("POST", `/topics/${tp.data.id}/resources`, { title: "Notes", url: "https://example.com" });
    expect(r.status).toBe(201);
    const t = await call<TopicDetail>("GET", `/topics/${tp.data.id}`);
    expect(t.data.resources).toHaveLength(1);
  });
});

describe("exams", () => {
  it("computes readiness from linked topics and surfaces weak ones", async () => {
    const course = (await call<CourseDetail>("GET", "/courses/6")).data; // 9709
    const topicIds = course.chapters[0]!.topics.map((t) => t.id);
    await call("PATCH", `/topics/${topicIds[0]}`, { status: "confident" });

    const created = await call<ExamWithCourse>("POST", "/exams", {
      courseId: 6,
      title: "P1 mock",
      kind: "mock",
      date: "2026-12-01",
      topicIds: [...topicIds, 999_999], // unknown id is ignored
    });
    expect(created.status).toBe(201);
    expect(created.data.daysLeft).toBe(10);
    expect(created.data.topicIds.sort()).toEqual([...topicIds].sort());
    expect(created.data.coverage.total).toBe(topicIds.length);
    expect(created.data.coverage.mastery).toBeCloseTo(1 / topicIds.length);

    const ov = (await call<Overview>("GET", "/overview")).data;
    expect(ov.upcomingExams[0]?.title).toBe("P1 mock");
    expect(ov.courses.cambridge.find((c) => c.id === 6)?.nextExam?.id).toBe(created.data.id);
    // Weak topics on an exam within 21 days need attention; confident ones don't.
    const attentionIds = ov.attention.map((a) => a.topic.id);
    expect(attentionIds).toContain(topicIds[1]);
    expect(attentionIds).not.toContain(topicIds[0]);
    expect(ov.attention[0]?.reason).toBe("P1 mock in 10 days");

    // Topics from a different course can't be linked.
    const other = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[0]!.topics[0]!.id;
    const upd = await call<ExamWithCourse>("PATCH", `/exams/${created.data.id}`, { topicIds: [other] });
    expect(upd.data.topicIds).toEqual([]);
  });

  it("validates dates", async () => {
    expect((await call("POST", "/exams", { courseId: 6, title: "x", date: "1 Dec" })).status).toBe(400);
  });
});

describe("sessions", () => {
  it("logs time, updates lastStudiedAt, weekly totals and streak", async () => {
    const topic = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[0]!.topics[0]!;
    await call("POST", "/sessions", { courseId: 7, topicId: topic.id, minutes: 40 });
    await call("POST", "/sessions", { courseId: 7, minutes: 20, date: "2026-11-20" });
    await call("POST", "/sessions", { courseId: 1, minutes: 30, date: "2026-11-19" });
    await call("POST", "/sessions", { courseId: 1, minutes: 30, date: "2026-11-01" }); // outside week

    const ov = (await call<Overview>("GET", "/overview")).data;
    expect(ov.streak).toBe(3);
    expect(ov.minutesThisWeek).toBe(90);
    expect(ov.days).toHaveLength(14);
    expect(ov.days.at(-1)).toEqual({ date: "2026-11-21", minutes: 40 });
    expect(ov.courses.cambridge.find((c) => c.id === 7)?.minutesThisWeek).toBe(60);

    const t = (await call<TopicDetail>("GET", `/topics/${topic.id}`)).data;
    expect(t.lastStudiedAt).toBeTruthy();
    expect(t.sessions).toHaveLength(1);
  });

  it("rejects a topic from another course", async () => {
    const topic = (await call<CourseDetail>("GET", "/courses/7")).data.chapters[0]!.topics[0]!;
    const res = await call("POST", "/sessions", { courseId: 6, topicId: topic.id, minutes: 10 });
    expect(res.status).toBe(400);
  });
});

describe("export", () => {
  it("dumps all tables", async () => {
    const res = await call<Record<string, unknown[]>>("GET", "/export");
    expect(res.status).toBe(200);
    expect(res.data.courses).toHaveLength(8);
    expect((res.data.topics as unknown[]).length).toBeGreaterThan(100);
  });
});

describe("papers", () => {
  const course = async (id: number) => (await call<CourseDetail>("GET", `/courses/${id}`)).data;

  it("creates Cambridge papers, links chapters, adds Paper 5 skills chapters, idempotently", async () => {
    const maths = await course(6);
    expect(maths.papers.map((p) => `${p.code}:${p.short}`)).toEqual([
      "Paper 1:P1", "Paper 3:P3", "Paper 4:M1", "Paper 5:S1", "Paper 6:S2",
    ]);
    const p1 = maths.papers[0]!;
    const p1Chapters = maths.chapters.filter((c) => c.paperId === p1.id);
    expect(p1Chapters.length).toBe(8);
    expect(p1Chapters.every((c) => c.title.startsWith("P1 ·"))).toBe(true);
    expect(maths.chapters.every((c) => c.paperId !== null)).toBe(true);

    const phys = await course(7);
    expect(phys.papers.map((p) => p.code)).toEqual(["Paper 1", "Paper 2", "Paper 3", "Paper 4", "Paper 5"]);
    const p5 = phys.papers[4]!;
    expect(phys.chapters.find((c) => c.paperId === p5.id)?.topics.length).toBe(5);

    // SABIS untouched
    expect((await course(1)).papers).toEqual([]);
    // Running again changes nothing
    expect(ensureCambridgePapers(db)).toBe(0);
    expect((await course(7)).chapters.length).toBe(phys.chapters.length);
  });

  it("completed papers keep topics but leave active progress, coverage, deadlines and attention", async () => {
    let maths = await course(6);
    const p1 = maths.papers.find((p) => p.short === "P1")!;
    const p1Topic = maths.chapters.find((c) => c.paperId === p1.id)!.topics[0]!;
    const p3 = maths.papers.find((p) => p.short === "P3")!;
    const p3Topic = maths.chapters.find((c) => c.paperId === p3.id)!.topics[0]!;
    const totalBefore = maths.counts.not_started;

    const exam = await call<ExamWithCourse>("POST", "/exams", {
      courseId: 6, paperId: p1.id, title: "P1 resit", date: "2026-11-30", topicIds: [p1Topic.id, p3Topic.id],
    });
    expect(exam.data.active).toBe(true);
    expect(exam.data.coverage.total).toBe(2);

    const res = await call<CourseDetail>("PATCH", `/papers/${p1.id}`, { status: "completed" });
    expect(res.status).toBe(200);
    maths = res.data;
    expect(maths.papers.find((p) => p.id === p1.id)?.status).toBe("completed");
    const p1Count = maths.chapters.filter((c) => c.paperId === p1.id).reduce((s, c) => s + c.topics.length, 0);
    expect(maths.counts.not_started).toBe(totalBefore - p1Count); // active only
    expect(maths.allCounts.not_started).toBe(totalBefore); // reference keeps everything
    expect(maths.chapters.find((c) => c.paperId === p1.id)?.active).toBe(false);

    const t = (await call<TopicDetail>("GET", `/topics/${p1Topic.id}`)).data;
    expect(t.active).toBe(false);
    expect(t.paper?.short).toBe("P1");

    const ov = (await call<Overview>("GET", "/overview")).data;
    expect(ov.upcomingExams.find((e) => e.id === exam.data.id)).toBeUndefined();
    expect(ov.attention.some((a) => a.topic.id === p1Topic.id)).toBe(false);
    const examNow = (await call<ExamWithCourse[]>("GET", "/exams")).data.find((e) => e.id === exam.data.id)!;
    expect(examNow.active).toBe(false);
    expect(examNow.coverage.total).toBe(1); // only the active P3 topic counts
    expect(ov.recent.some((a) => a.kind === "paper_status")).toBe(true);
  });

  it("rejects a paper from another course and invalid statuses", async () => {
    const phys = await course(7);
    const bad = await call("POST", "/exams", { courseId: 6, paperId: phys.papers[0]!.id, title: "x", date: "2026-12-01" });
    expect(bad.status).toBe(400);
    expect((await call("PATCH", `/papers/${phys.papers[0]!.id}`, { status: "done" })).status).toBe(400);
  });

  it("deleting a course with papers works (cascade)", async () => {
    expect((await call("DELETE", "/courses/8")).status).toBe(204);
  });
});

describe("pre-migration backup", () => {
  it("snapshots an existing database (with its data) before applying pending migrations", () => {
    const dir = mkdtempSync(join(tmpdir(), "studyos-mig-"));
    try {
      const file = join(dir, "studyos.db");
      // An "old" database: existing data, no migrations recorded yet.
      const old = new Database(file);
      old.exec("CREATE TABLE notes_from_before (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes_from_before (body) VALUES ('keep me');");
      old.close();
      const logs: string[] = [];
      const migrated = openDatabase(file, { log: (m) => logs.push(m) });
      expect(logs[0]).toMatch(/Backed up database before migrating/);
      const backups = readdirSync(join(dir, "backups"));
      expect(backups).toHaveLength(1);
      const snap = new Database(join(dir, "backups", backups[0]!), { readonly: true });
      expect(snap.pragma("integrity_check", { simple: true })).toBe("ok");
      expect((snap.prepare("select body from notes_from_before").get() as { body: string }).body).toBe("keep me");
      snap.close();
      // Migrated DB has the new schema and still has the old data.
      expect(migrated.$client.prepare("select count(*) as n from courses").get()).toEqual({ n: 0 });
      expect((migrated.$client.prepare("select body from notes_from_before").get() as { body: string }).body).toBe("keep me");
      migrated.$client.close();
      // Re-opening an up-to-date DB makes no further backup.
      openDatabase(file).$client.close();
      expect(readdirSync(join(dir, "backups"))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("backups", () => {
  it("POST /backup writes a verified snapshot to data/backups", async () => {
    const res = await call<{ file: string; integrity: string; courseCount: number }>("POST", "/backup");
    expect(res.status).toBe(201);
    expect(res.data.integrity).toBe("ok");
    expect(res.data.courseCount).toBe(8);
    expect(readdirSync(join(TEST_DATA, "backups"))).toContain(res.data.file);
  });

  it("writes a consistent, openable snapshot", () => {
    const dir = mkdtempSync(join(tmpdir(), "studyos-bk-"));
    try {
      const file = backupDatabase(db.$client, dir, "test");
      const copy = new Database(file, { readonly: true });
      expect((copy.prepare("select count(*) as n from courses").get() as { n: number }).n).toBe(8);
      copy.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("topic quick find", () => {
  it("matches every word, across curricula, skipping archived courses", async () => {
    const hit = await call<{ title: string; curriculum: string; courseId: number }[]>("GET", "/topics/find?q=photoelectric");
    expect(hit.status).toBe(200);
    expect(hit.data.length).toBeGreaterThan(0);
    expect(hit.data.every((t) => t.title.toLowerCase().includes("photoelectric"))).toBe(true);
    expect((await call<unknown[]>("GET", "/topics/find?q=")).data).toEqual([]);
    expect((await call<unknown[]>("GET", "/topics/find?q=photoelectric%20zzzz")).data).toEqual([]);
    await call("PATCH", `/courses/${hit.data[0]!.courseId}`, { archived: true });
    const after = await call<{ courseId: number }[]>("GET", "/topics/find?q=photoelectric");
    expect(after.data.some((t) => t.courseId === hit.data[0]!.courseId)).toBe(false);
  });
});
