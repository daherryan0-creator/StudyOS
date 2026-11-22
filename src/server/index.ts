/**
 * Server entry point. Binds to 127.0.0.1 only — StudyOS is never exposed on
 * your network. In production mode it also serves the built web UI from /dist.
 */
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import { createChatGPTConnection } from "./ai/chatgpt/connection";
import { createVisionOcr } from "./materials/ocr";
import { createApp } from "./app";
import { openDatabase } from "./db/client";
import { ensureCambridgePapers, seedIfEmpty } from "./db/seed";
import { documents } from "./db/schema";
import { registryFromEnv } from "./ai/registry";
import { eq } from "drizzle-orm";

const ROOT = resolve(import.meta.dirname, "../..");
// Local secrets/config (never committed). Node's built-in loader; no extra dependency.
// STUDYOS_SKIP_DOTENV=1 (used by the smoke test) guarantees real keys are never loaded.
if (!process.env.STUDYOS_SKIP_DOTENV && existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));
const DATA_DIR = resolve(ROOT, process.env.STUDYOS_DATA_DIR ?? "data");
const DB_FILE = resolve(DATA_DIR, "studyos.db");
const isProd = process.env.NODE_ENV === "production";
const PORT = Number(process.env.STUDYOS_API_PORT ?? (isProd ? 4317 : 4318));

const db = openDatabase(DB_FILE, { log: (m) => console.log(m) });
if (seedIfEmpty(db)) console.log("Seeded StudyOS with your 8 courses.");
const withPapers = ensureCambridgePapers(db);
if (withPapers) console.log(`Added exam papers to ${withPapers} Cambridge course(s).`);

// "Continue with ChatGPT": encrypted credentials live outside the project folder
// (never in Git or data/ exports). Nothing contacts OpenAI until the student signs in.
const chatgpt = createChatGPTConnection({
  storageDir: resolve(process.env.STUDYOS_CHATGPT_DIR ?? resolve(homedir(), "Library/Application Support/StudyOS/chatgpt")),
  redirectPort: Number(process.env.STUDYOS_CHATGPT_REDIRECT_PORT ?? 4319),
});
const ai = registryFromEnv(process.env, { chatgpt });
// Scanned/handwritten pages are read on this Mac (Apple Vision); disable with STUDYOS_OCR=off.
const ocr = process.env.STUDYOS_OCR === "off" ? null : createVisionOcr(DATA_DIR);
const api = createApp({ db, dataDir: DATA_DIR, ai, ocr });
// Resume text extraction that was interrupted by a restart.
for (const d of db.select({ id: documents.id }).from(documents).where(eq(documents.textStatus, "pending")).all())
  void api.queue.enqueue(d.id);

// Poll only individually approved files while StudyOS is running.
const notebookTimer = setInterval(() => { void api.notebooks.syncAutomatic(); }, 30_000);
notebookTimer.unref();
void api.notebooks.syncAutomatic();

const root = new Hono();
root.route("/", api);

if (isProd) {
  const dist = resolve(ROOT, "dist");
  if (!existsSync(resolve(dist, "index.html"))) {
    console.error("No build found. Run `npm run build` first (or `npm start`, which builds).");
    process.exit(1);
  }
  const indexHtml = readFileSync(resolve(dist, "index.html"), "utf8");
  root.use("/*", serveStatic({ root: relative(process.cwd(), dist) }));
  // Client-side routes (e.g. /courses/3) fall back to the SPA shell.
  root.get("*", (c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Not found" }, 404) : c.html(indexHtml)));
}

serve({ fetch: root.fetch, port: PORT, hostname: "127.0.0.1" }, async (info) => {
  console.log(`StudyOS ${isProd ? "app" : "API"} on http://127.0.0.1:${info.port}`);
  console.log(`Database: ${DB_FILE}`);
  for (const p of ai.providers) {
    const s = await p.status();
    // Only availability is logged — never key values.
    console.log(`AI ${p.id}: ${s.available ? "configured" : `not configured — ${s.reason}`}`);
  }
});

const shutdown = () => {
  clearInterval(notebookTimer);
  db.$client.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
