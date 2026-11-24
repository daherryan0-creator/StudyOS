/**
 * Quality checks for a generated note, run on this Mac (no AI): syllabus coverage,
 * excluded content, LaTeX that won't render, formulas whose symbols aren't explained,
 * missing units (science), repetition, unhidden solutions and copied passages.
 */
import katex from "katex";
import { parseBlocks, splitSections, type NoteBlock, type NoteQuality, type Subject } from "../../shared/notes";
import { bareTitle, type GatheredSources } from "./gather";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function mathSpans(md: string): { tex: string; display: boolean }[] {
  const out: { tex: string; display: boolean }[] = [];
  const noCode = md.replace(/```[\s\S]*?```/g, "");
  const display = /\$\$([\s\S]+?)\$\$/g;
  let m: RegExpExecArray | null;
  while ((m = display.exec(noCode))) out.push({ tex: m[1]!, display: true });
  const rest = noCode.replace(display, " ");
  const inline = /(?<!\\)\$([^$\n]+?)(?<!\\)\$/g;
  while ((m = inline.exec(rest))) out.push({ tex: m[1]!, display: false });
  return out;
}

function flatten(blocks: NoteBlock[], kind?: string): { kind: string; title: string; text: string; nested: NoteBlock[] }[] {
  const out: { kind: string; title: string; text: string; nested: NoteBlock[] }[] = [];
  for (const b of blocks) {
    if (b.type === "callout") {
      out.push({ kind: b.kind, title: b.title, text: textOf(b.blocks), nested: b.blocks });
      out.push(...flatten(b.blocks, b.kind));
    }
  }
  void kind;
  return out;
}
const textOf = (blocks: NoteBlock[]): string =>
  blocks.map((b) => (b.type === "md" ? b.text : b.type === "callout" ? `${b.title}\n${textOf(b.blocks)}` : "")).join("\n");

const UNIT_HINT =
  /\\(?:text|mathrm)\{\s*(?:m|s|kg|J|N|W|V|A|K|Hz|Pa|C|T|eV|mol|dm|cm|nm|g|Ω|ohm)\b|\b(?:unit|units|SI|dimensionless|no units|joules?|metres?|meters?|seconds?|kelvin|hertz|newtons?|volts?|watts?|electronvolts?|mol\s*dm|kg|m\s*s)\b|\bm\s*s\^\{?-1|[\s(]eV\b|\bJ\b|\bHz\b/i;

export function checkNote(
  content: string,
  g: Pick<GatheredSources, "topics" | "coverage" | "texts">,
  subject: Subject,
  droppedCitations: number,
  now: string,
): NoteQuality {
  const note = splitSections(content);
  const titles = note.sections.map((s) => norm(s.title));
  const hasSection = (t: { title: string; number: string }) => {
    const name = norm(bareTitle(t.title));
    return titles.some((x) => (t.number && x.startsWith(t.number.replace(/\./g, " "))) || (name.length > 3 && x.includes(name)));
  };
  const missingTopics = g.topics.filter((t) => !t.excluded && !hasSection(t)).map((t) => t.title);
  const excludedPresent = g.topics.filter((t) => t.excluded && hasSection(t)).map((t) => t.title);
  const sourceGaps = g.coverage
    .filter((c) => !c.excluded && (c.textbook + c.notebook + c.worksheet === 0 || c.unverifiedPages.length))
    .map((c) => (c.textbook + c.notebook + c.worksheet === 0 ? `${c.title}: no material found` : `${c.title}: textbook pages ${c.unverifiedPages.join(", ")} unverified`));

  const notationErrors: string[] = [];
  for (const { tex, display } of mathSpans(content)) {
    try {
      katex.renderToString(tex, { throwOnError: true, displayMode: display, strict: "ignore" });
    } catch {
      if (notationErrors.length < 20) notationErrors.push((display ? "$$" : "$") + tex.trim().slice(0, 80) + (display ? "$$" : "$"));
    }
  }

  const undefinedSymbols: string[] = [];
  const missingUnits: string[] = [];
  let unhiddenSolutions = 0;
  const science = subject === "physics" || subject === "chemistry";
  for (const s of note.sections) {
    const blocks = parseBlocks(s.body);
    for (const c of flatten(blocks)) {
      if (c.kind === "formula") {
        const explains = /\bwhere\b|^\s*[-*]\s*\$[^$]+\$\s*(?:[:=—–-]|is\b|are\b)/im.test(c.text) || /\|\s*symbol/i.test(c.text);
        if (!explains) undefinedSymbols.push(`${s.title}: ${c.title || "formula"}`);
        if (science && !UNIT_HINT.test(c.text)) missingUnits.push(`${s.title}: ${c.title || "formula"}`);
      }
      if (c.kind === "practice" && !c.nested.some((b) => b.type === "callout" && b.kind === "solution")) unhiddenSolutions++;
    }
    // Display formulas outside formula blocks / tables should be explained right after them.
    const loose = s.body.replace(/^\s*:::formula[\s\S]*?^\s*:::\s*$/gim, "");
    const re = /\$\$([\s\S]+?)\$\$/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(loose))) {
      const after = loose.slice(m.index + m[0].length, m.index + m[0].length + 400);
      const symbols = (m[1]!.match(/(?<![\\a-zA-Z])[a-zA-Z](?![a-zA-Z])/g) ?? []).length;
      if (symbols >= 2 && !/\bwhere\b|\bis the\b|\bare the\b|\bdenotes?\b|\bstands? for\b/i.test(after) && !/:::example|:::solution/.test(loose.slice(Math.max(0, m.index - 600), m.index)))
        if (undefinedSymbols.length < 30) undefinedSymbols.push(`${s.title}: $$${m[1]!.trim().slice(0, 50)}$$`);
    }
  }

  // Paragraphs repeated almost word for word.
  const paras = content
    .split(/\n\s*\n/)
    .map((p) => norm(p))
    .filter((p) => p.split(" ").length >= 14);
  const repeated: string[] = [];
  const shingles = (p: string) => {
    const w = p.split(" ");
    const set = new Set<string>();
    for (let i = 0; i + 3 <= w.length; i++) set.add(w.slice(i, i + 3).join(" "));
    return set;
  };
  const sets = paras.map(shingles);
  for (let i = 0; i < paras.length; i++)
    for (let j = i + 1; j < paras.length; j++) {
      const a = sets[i]!, b = sets[j]!;
      let inter = 0;
      for (const x of a) if (b.has(x)) inter++;
      if (inter / Math.max(1, Math.min(a.size, b.size)) > 0.8 && repeated.length < 10) repeated.push(paras[j]!.slice(0, 90));
    }

  // Long passages copied from a source (25 consecutive words).
  const corpus = norm(g.texts.join(" "));
  const words = norm(content.replace(/\$[^$]*\$/g, " ")).split(" ");
  let copiedPassages = 0;
  for (let i = 0; i + 25 <= words.length; i += 25) {
    const win = words.slice(i, i + 25).join(" ");
    if (corpus.includes(win)) copiedPassages++;
  }

  return {
    checkedAt: now,
    missingTopics,
    excludedPresent,
    sourceGaps,
    notationErrors,
    undefinedSymbols: undefinedSymbols.slice(0, 30),
    missingUnits: missingUnits.slice(0, 30),
    droppedCitations,
    repeated,
    unhiddenSolutions,
    copiedPassages,
  };
}
