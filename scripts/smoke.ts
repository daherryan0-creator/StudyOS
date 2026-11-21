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
import Database from "better-sqlite3";
import { PDFDocument, StandardFonts } from "pdf-lib";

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
    // Never load the real .env and blank every key: the smoke test can't make paid calls.
    env: {
      ...process.env,
      STUDYOS_SKIP_DOTENV: "1",
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      OLLAMA_HOST: "http://127.0.0.1:9",
      // Throwaway ChatGPT credential folder: never the real sign-in or Keychain item.
      STUDYOS_CHATGPT_DIR: join(dataDir, "chatgpt"),
      STUDYOS_CHATGPT_REDIRECT_PORT: "0",
      STUDYOS_DATA_DIR: dataDir,
      STUDYOS_API_PORT: String(PORT),
      NODE_ENV: "development",
    },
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

  // Materials: upload a PDF and wait for local text extraction.
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText("Kirchhoff's first law: the sum of currents into a junction is zero.", { x: 40, y: 700, size: 12, font });
  const pdfBytes = await pdf.save();
  const fd = new FormData();
  fd.set("courseId", "7");
  fd.set("kind", "notes");
  fd.append("file", new File([new Uint8Array(pdfBytes)], "Smoke circuits.pdf", { type: "application/pdf" }));
  const up = await fetch(`${BASE}/documents`, { method: "POST", body: fd });
  const docId = ((await up.json()) as any[])[0]?.id as number;
  check("upload PDF → 201", up.status === 201 && !!docId);
  for (let i = 0; i < 40 && (await api("GET", `/documents/${docId}`)).data?.textStatus === "pending"; i++)
    await new Promise((r) => setTimeout(r, 100));
  check("text extracted", (await api("GET", `/documents/${docId}`)).data?.textStatus === "extracted");

  // Tutor conversation with a chosen model (no AI call is made).
  const conv = await api("POST", "/conversations", { courseId: 7, mode: "guided", model: "gpt-6.2-sol" });
  check("conversation created with model", conv.status === 201 && conv.data?.model === "gpt-6.2-sol");
  const status = (await api("GET", "/ai/status")).data;
  check("local-only mode without keys", status?.localOnly === true);
  check("paid API billing off by default", status?.paidApiEnabled === false);
  check(
    "ChatGPT not signed in, no plan models assumed",
    status?.chatgpt?.status === "disconnected" && !status?.models?.some((m: any) => m.provider === "chatgpt"),
  );
  const send = await api("POST", `/conversations/${conv.data.id}/messages`, { content: "hello" });
  check("no provider → message refused before sending (503)", send.status === 503);
  check("refused message was not stored", (await api("GET", `/conversations/${conv.data.id}`)).data?.messages?.length === 0);

  // Manual backup, verified independently.
  const bk = await api("POST", "/backup");
  check("manual backup → 201, integrity ok", bk.status === 201 && bk.data?.integrity === "ok");
  const backupFile = join(dataDir, "backups", bk.data.file);
  const snap = new Database(backupFile, { readonly: true });
  check(
    "backup contains the new course and document",
    (snap.prepare("select count(*) as n from courses where name = ?").get("Smoke Biology") as { n: number }).n === 1 &&
      (snap.prepare("select count(*) as n from documents").get() as { n: number }).n === 1,
  );
  snap.close();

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
  const docAfter = (await api("GET", `/documents/${docId}`)).data;
  check("document persisted", docAfter?.title === "Smoke circuits" && docAfter?.textStatus === "extracted");
  const fileRes = await fetch(`${BASE}/documents/${docId}/file`);
  const served = new Uint8Array(await fileRes.arrayBuffer());
  check("stored file served byte-identical", served.length === pdfBytes.length && served.every((b, i) => b === pdfBytes[i]));
  const hits = (await api("GET", "/search?q=kirchhoff%20junction")).data as any[];
  check("search index persisted (page reference)", hits?.[0]?.document?.id === docId && hits?.[0]?.page === 1);
  const convAfter = (await api("GET", `/conversations/${conv.data.id}`)).data;
  check("conversation + chosen model persisted", convAfter?.model === "gpt-6.2-sol" && convAfter?.mode === "guided");
  const snap2 = new Database(backupFile, { readonly: true });
  check("backup still valid after restart", snap2.pragma("integrity_check", { simple: true }) === "ok");
  snap2.close();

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
