/**
 * Server entry point. Binds to 127.0.0.1 only — StudyOS is never exposed on
 * your network. In production mode it also serves the built web UI from /dist.
 */
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { createApp } from "./app";
import { openDatabase } from "./db/client";
import { ensureCambridgePapers, seedIfEmpty } from "./db/seed";

const ROOT = resolve(import.meta.dirname, "../..");
const DATA_DIR = resolve(ROOT, process.env.STUDYOS_DATA_DIR ?? "data");
const DB_FILE = resolve(DATA_DIR, "studyos.db");
const isProd = process.env.NODE_ENV === "production";
const PORT = Number(process.env.STUDYOS_API_PORT ?? (isProd ? 4317 : 4318));

const db = openDatabase(DB_FILE, { log: (m) => console.log(m) });
if (seedIfEmpty(db)) console.log("Seeded StudyOS with your 8 courses.");
const withPapers = ensureCambridgePapers(db);
if (withPapers) console.log(`Added exam papers to ${withPapers} Cambridge course(s).`);

const root = new Hono();
root.route("/", createApp({ db }));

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

serve({ fetch: root.fetch, port: PORT, hostname: "127.0.0.1" }, (info) => {
  console.log(`StudyOS ${isProd ? "app" : "API"} on http://127.0.0.1:${info.port}`);
  console.log(`Database: ${DB_FILE}`);
});

const shutdown = () => {
  db.$client.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
