/**
 * conversations and revision_plans keep createdAt and updatedAt in separate columns
 * (before migration 0009 both properties mapped onto created_at).
 */
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Conversation, ConversationSummary, RevisionPlan, RevisionPlanSummary } from "../src/shared/api";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

describe("updatedAt vs createdAt", () => {
  let app: ReturnType<typeof createApp>;
  let clock: Date;
  const T0 = new Date(Date.UTC(2026, 10, 22, 10, 0, 0));
  const T1 = new Date(Date.UTC(2026, 10, 22, 12, 30, 0));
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
    const db = openDatabase(":memory:");
    seedIfEmpty(db);
    ensureCambridgePapers(db);
    clock = T0;
    app = createApp({ db, dataDir: tempDir("studyos-ts-"), now: () => clock });
  });

  it("updating a conversation moves updatedAt and keeps createdAt", async () => {
    const created = (await call<Conversation>("POST", "/conversations", { courseId: 7, mode: "explain" })).data;
    expect(created.createdAt).toBe(T0.toISOString());
    expect(created.updatedAt).toBe(T0.toISOString());

    clock = T1;
    const r = await call<Conversation>("PATCH", `/conversations/${created.id}`, { title: "Renamed" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ title: "Renamed", createdAt: T0.toISOString(), updatedAt: T1.toISOString() });

    const list = (await call<ConversationSummary[]>("GET", "/conversations")).data;
    expect(list.find((c) => c.id === created.id)).toMatchObject({ createdAt: T0.toISOString(), updatedAt: T1.toISOString() });
  });

  it("lists conversations by last change, not creation", async () => {
    const a = (await call<Conversation>("POST", "/conversations", { courseId: 7, title: "A" })).data;
    clock = new Date(T0.getTime() + 60_000);
    const b = (await call<Conversation>("POST", "/conversations", { courseId: 7, title: "B" })).data;
    clock = T1;
    await call("PATCH", `/conversations/${a.id}`, { title: "A2" });
    const ids = (await call<ConversationSummary[]>("GET", "/conversations")).data.map((c) => c.id);
    expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(b.id));
  });

  it("updating a revision plan moves updatedAt and keeps createdAt", async () => {
    const course = (await call<{ chapters: { id: number }[] }>("GET", "/courses/6")).data;
    const plan = (
      await call<RevisionPlan>("POST", "/revision/plans", {
        courseId: 6,
        newExam: { title: "P3 mock", date: "2026-11-23" },
        chapterIds: [course.chapters[0]!.id],
        hours: 2,
      })
    ).data;
    expect(plan.createdAt).toBe(T0.toISOString());
    expect(plan.updatedAt).toBe(T0.toISOString());

    clock = T1;
    const r = await call<RevisionPlan>("PUT", `/revision/plans/${plan.id}/time`, { hoursLeft: 1 });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ minutesLeft: 60, createdAt: T0.toISOString(), updatedAt: T1.toISOString() });

    const list = (await call<RevisionPlanSummary[]>("GET", "/revision/plans")).data;
    expect(list.find((p) => p.id === plan.id)).toMatchObject({ createdAt: T0.toISOString(), updatedAt: T1.toISOString() });
  });
});

describe("migration 0009", () => {
  const MIGRATIONS = resolve(import.meta.dirname, "../src/server/db/migrations");

  it("backs up, then fills updated_at from created_at for existing rows", () => {
    // Build a database at migration 0008 (the state before this fix).
    const old = tempDir("studyos-mig-src-");
    cpSync(MIGRATIONS, old, { recursive: true });
    const journalFile = join(old, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as { entries: { tag: string }[] };
    const at0009 = journal.entries.findIndex((e) => e.tag.startsWith("0009_"));
    expect(at0009).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, at0009);
    writeFileSync(journalFile, JSON.stringify(journal));

    const dataDir = tempDir("studyos-mig-");
    const file = join(dataDir, "studyos.db");
    const sqlite = new Database(file);
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: old });
    const stamp = "2026-11-20T08:15:00.000Z";
    sqlite.exec(`
      insert into courses (id, name, curriculum) values (1, 'Maths', 'cambridge');
      insert into conversations (id, course_id, title, created_at) values (1, 1, 'Old chat', '${stamp}');
      insert into messages (conversation_id, role, content) values (1, 'user', 'hello');
      insert into revision_plans (id, course_id, title, exam_date, minutes_available, minutes_left, created_at)
        values (1, 1, 'Old plan', '2026-11-23', 120, 120, '${stamp}');
    `);
    sqlite.close();

    const db = openDatabase(file);
    expect(readdirSync(join(dataDir, "backups")).some((f) => f.includes("pre-migration"))).toBe(true);
    const c = db.$client.prepare("select created_at, updated_at from conversations where id = 1").get();
    const p = db.$client.prepare("select created_at, updated_at from revision_plans where id = 1").get();
    expect(c).toEqual({ created_at: stamp, updated_at: stamp });
    expect(p).toEqual({ created_at: stamp, updated_at: stamp });
    expect(db.$client.prepare("select count(*) as n from messages").get()).toEqual({ n: 1 });
    db.$client.close();
  });
});
