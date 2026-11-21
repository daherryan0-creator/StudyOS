/**
 * End-to-end smoke test against the REAL server process.
 * Uses a throwaway data directory — never touches ./data.
 *
 *   npm run smoke
 *
 * Flow: start server → exercise key API flows → stop → restart → verify data
 * persisted → export backup → stop. Exits non-zero on any failure.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PORT = 4390 + Math.floor(Math.random() * 9);
const BASE = `http://127.0.0.1:${PORT}/api`;
const dataDir = mkdtempSync(join(tmpdir(), "studyos-smoke-"));
let failures = 0;
let passes = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}`, detail ?? "");
  }
}

async function startServer(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
    cwd: ROOT,
    env: { ...process.env, STUDYOS_DATA_DIR: dataDir, STUDYOS_API_PORT: String(PORT), NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout!.on("data", (d) => (log += d));
  child.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return child;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill();
  throw new Error(`Server did not start:\n${log}`);
}

async function stopServer(child: ChildProcess) {
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await exited;
}

async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function main() {
  console.log(`Smoke test — temp data dir ${dataDir}, port ${PORT}`);
  let server = await startServer();
  console.log("Run 1: write data");

  const courses = (await api("GET", "/courses")).data as any[];
  check("seeded 8 courses", courses.length === 8, courses.length);

  const created = await api("POST", "/courses", { curriculum: "sabis", name: "Smoke Biology", color: "moss" });
  check("create course → 201", created.status === 201, created);
  const courseId = created.data.id as number;

  const ch = await api("POST", `/courses/${courseId}/chapters`, { title: "Cells" });
  check("create chapter → 201", ch.status === 201);
  const renamed = await api("PATCH", `/chapters/${ch.data.id}`, { title: "Cell biology" });
  check("rename chapter", renamed.data?.title === "Cell biology", renamed.data);

  const t = await api("POST", `/chapters/${ch.data.id}/topics`, { title: "Mitosis" });
  const notes = "## Mitosis\n\n$$2n \\to 2n$$ — notes with *LaTeX*";
  const saved = await api("PATCH", `/topics/${t.data.id}`, { notes, status: "reviewing" });
  check("save notes + status", saved.data?.notes === notes && saved.data?.status === "reviewing");

  const sess = await api("POST", "/sessions", { courseId, topicId: t.data.id, minutes: 35 });
  check("record study time → 201", sess.status === 201, sess);

  const bad = await api("POST", "/sessions", { courseId, minutes: 0 });
  check("invalid session rejected with 400", bad.status === 400);

  await stopServer(server);
  console.log("Run 2: restart and verify persistence");
  server = await startServer();

  const after = (await api("GET", `/courses/${courseId}`)).data;
  check("course persisted", after?.name === "Smoke Biology");
  check("chapter rename persisted", after?.chapters?.[0]?.title === "Cell biology");
  const topic = (await api("GET", `/topics/${t.data.id}`)).data;
  check("notes persisted", topic?.notes === notes);
  check("status persisted", topic?.status === "reviewing");
  check("session persisted + lastStudiedAt set", topic?.sessions?.[0]?.minutes === 35 && !!topic?.lastStudiedAt);
  check("not re-seeded on restart", ((await api("GET", "/courses")).data as any[]).length === 9);

  const res = await fetch(`${BASE}/export`);
  const dump = (await res.json()) as any;
  check("export is a download", (res.headers.get("content-disposition") ?? "").includes("attachment"));
  check(
    "export contains the new data",
    dump.courses.some((c: any) => c.name === "Smoke Biology") &&
      dump.topics.some((x: any) => x.notes === notes) &&
      dump.studySessions.some((s: any) => s.minutes === 35),
  );

  await stopServer(server);
  console.log(`\n${passes} passed, ${failures} failed`);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(() => {
    rmSync(dataDir, { recursive: true, force: true });
    process.exit(failures ? 1 : 0);
  });
