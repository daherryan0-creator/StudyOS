import { beforeEach, describe, expect, it } from "vitest";
import type { CourseDetail, CourseSummary, ExamWithCourse, Overview, TopicDetail } from "../src/shared/api";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { seedIfEmpty } from "../src/server/db/seed";

// Pin "today" to 2026-11-21 (local noon, so timezone can't shift the date).
const NOW = new Date(2026, 10, 21, 12, 0, 0);

let app: ReturnType<typeof createApp>;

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
  const db = openDatabase(":memory:");
  seedIfEmpty(db);
  app = createApp({ db, now: () => NOW });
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
