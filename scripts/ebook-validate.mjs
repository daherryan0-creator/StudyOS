#!/usr/bin/env node
/**
 * Quality report for an imported SABIS e-book (local only; prints counts and page numbers, never book text).
 *
 *   node scripts/ebook-validate.mjs <documentId> [--api http://127.0.0.1:4318/api]
 *
 * Reads data/studyos.db read-only and calls the running StudyOS search API on this Mac.
 * Reports: pages, verified searchable text, uncertain maths, failures, coverage per section,
 * skipped/duplicate printed pages, maths-feature coverage, and an equation-search self-test
 * (each sampled equation line must bring back its own page).
 */
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const id = Number(process.argv[2]);
if (!Number.isInteger(id)) {
  console.error("usage: node scripts/ebook-validate.mjs <documentId>");
  process.exit(1);
}
const apiArg = process.argv.indexOf("--api");
const api = apiArg > 0 ? process.argv[apiArg + 1] : "http://127.0.0.1:4318/api";
const dataDir = resolve(process.env.STUDYOS_DATA_DIR ?? "data");
const db = new Database(join(dataDir, "studyos.db"), { readonly: true, fileMustExist: true });

const doc = db.prepare("select id, title, course_id as courseId, ebook_key as ebookKey from documents where id = ?").get(id);
if (!doc?.ebookKey) {
  console.error(`Document ${id} is not an imported e-book`);
  process.exit(1);
}
const pages = db
  .prepare("select page as seq, label, section, text, confidence from document_pages where document_id = ? order by page")
  .all(id);

const UNRESOLVED = "⟨?⟩";
const verified = pages.filter((p) => p.text.trim() && (p.confidence ?? 0) >= 0.95 && !p.text.includes(UNRESOLVED));
const unresolved = pages.filter((p) => p.text.includes(UNRESOLVED));
const lowConf = pages.filter((p) => p.text.trim() && (p.confidence ?? 0) < 0.95 && !p.text.includes(UNRESOLVED));
const empty = pages.filter((p) => !p.text.trim());
const dir = join(dataDir, "ebooks", String(id));
const noImage = pages.filter((p) => !existsSync(join(dir, `${p.seq}.jpg`)));
const noHtml = pages.filter((p) => !existsSync(join(dir, `${p.seq}.html`)));
const L = (list) => list.map((p) => p.label || `#${p.seq}`).join(", ") || "none";

console.log(`\n${doc.title} (document ${id}, ${doc.ebookKey})`);
console.log(`Pages imported:                 ${pages.length}`);
console.log(`Verified searchable text:       ${verified.length}`);
console.log(`Unreadable symbols (⟨?⟩):       ${unresolved.length}  [${L(unresolved)}]`);
console.log(`Layout-uncertain maths (<0.95): ${lowConf.length}  [${L(lowConf)}]`);
console.log(`Excluded from AI (<0.6):        ${pages.filter((p) => (p.confidence ?? 1) < 0.6).length}`);
console.log(`No text (blank/picture pages):  ${empty.length}  [${L(empty)}]`);
console.log(`Missing page image:             ${noImage.length}  [${L(noImage)}]`);
console.log(`Missing original HTML:          ${noHtml.length}  [${L(noHtml)}]`);

// Printed-page continuity: inside a run (1–249, 1001–1096 …) every number once.
const nums = [...new Set(pages.map((p) => Number(p.label)).filter(Number.isInteger))].sort((a, b) => a - b);
const holes = [];
for (let i = 1; i < nums.length; i++) if (nums[i] - nums[i - 1] > 1 && nums[i] - nums[i - 1] < 10) for (let n = nums[i - 1] + 1; n < nums[i]; n++) holes.push(n);
const counts = new Map();
for (const p of pages) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
console.log(`Skipped printed pages:          ${holes.length}  [${holes.join(", ") || "none"}]`);
console.log(`Duplicate printed pages:        ${[...counts].filter(([, n]) => n > 1).map(([l]) => l).join(", ") || "none"}`);
const seqGaps = [];
for (let s = 1; s <= (pages.at(-1)?.seq ?? 0); s++) if (!pages.some((p) => p.seq === s)) seqGaps.push(s);
console.log(`Reading-order gaps:             ${seqGaps.length}`);

console.log("\nCoverage by section (pages · verified · uncertain · printed range)");
const bySection = new Map();
for (const p of pages) {
  const s = bySection.get(p.section) ?? [];
  s.push(p);
  bySection.set(p.section, s);
}
for (const [section, list] of bySection) {
  const v = list.filter((p) => verified.includes(p)).length;
  const blank = list.filter((p) => !p.text.trim()).length;
  console.log(`  ${(section || "(none)").padEnd(46)} ${String(list.length).padStart(3)} · ${String(v).padStart(3)} · ${String(list.length - v - blank).padStart(3)} · ${list[0].label}–${list.at(-1).label}`);
}

const FEATURES = {
  "Integrals (∫)": /∫/,
  "Derivatives (d/dx, ′)": /d\s*\/\s*d[a-z]|\(d[a-z]?\)\/\(d[a-z]\)|′/,
  "Fractions (a)/(b)": /\)\/\(/,
  "Exponents ^()": /\^\(/,
  "Roots (√)": /√/,
  "Trigonometric (sin, cos, tan …)": /\b(sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan)\b/,
  "Greek letters": /[Α-Ωα-ω]/,
  "Inequalities / signs (≤ ≥ ≠ ± ∞)": /[≤≥≠±∓∞≈]/,
  "Sums and limits (Σ, lim)": /Σ|∑|\blim\b/,
  "Graphs / diagrams (mentioned)": /\b(graph|figure|diagram|sketch|curve)\b/i,
};
console.log("\nMaths features (pages with the feature · of those verified · uncertain pages)");
for (const [name, re] of Object.entries(FEATURES)) {
  const hit = pages.filter((p) => re.test(p.text));
  const v = hit.filter((p) => verified.includes(p));
  const u = hit.filter((p) => !verified.includes(p));
  console.log(`  ${name.padEnd(36)} ${String(hit.length).padStart(3)} · ${String(v.length).padStart(3)} · ${u.length ? L(u).slice(0, 120) : "none"}`);
}

// Equation-search self-test: sample one maths line per verified page, search it, expect that page back.
const mathLine = (t) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 12 && l.length <= 90 && /[=∫√≤≥]|\^\(|\)\/\(/.test(l) && /[a-z]/i.test(l))
    .sort((a, b) => b.length - a.length)[0];
const sample = verified.filter((p) => mathLine(p.text));
const misses = [];
let top1 = 0;
let top3 = 0;
for (const p of sample) {
  const q = mathLine(p.text);
  const res = await fetch(`${api}/search?q=${encodeURIComponent(q)}&courseId=${doc.courseId}`);
  const hits = (await res.json()).filter((h) => h.document.id === id).map((h) => h.page);
  if (hits[0] === p.seq) top1++;
  if (hits.slice(0, 3).includes(p.seq)) top3++;
  else misses.push(p);
}
console.log(`\nEquation search (sampled maths line from ${sample.length} verified pages → own page)`);
console.log(`  first result is the right page: ${top1}/${sample.length}`);
console.log(`  right page in top 3:            ${top3}/${sample.length}`);
console.log(`  not found in top 3:             [${L(misses)}]`);
db.close();
