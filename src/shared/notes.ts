/**
 * Revision-guide notes: modes, subject profiles and the block syntax shared by
 * the generator, the quality checks and the renderer.
 *
 * Notes are Markdown ($…$ / $$…$$ LaTeX, GFM tables, [S#] citations) with:
 *   ## Section heading            one per syllabus subsection (regenerated individually)
 *   :::kind Optional title        a callout block, closed by a line ":::"
 *   ```plot {json}```             a function graph drawn in the app
 * Callout kinds: definition, formula, key, example, misconception, exam, tip,
 * diagram, details (collapsed), practice (with a nested :::solution, hidden
 * until asked), missing (a concept the sources don't cover).
 */

export const NOTE_MODES = ["full", "last_minute", "formula_sheet", "weakness"] as const;
export type NoteMode = (typeof NOTE_MODES)[number];

export const NOTE_MODE_LABEL: Record<NoteMode, string> = {
  full: "Full chapter explanation",
  last_minute: "Last-minute revision",
  formula_sheet: "Formula & definition sheet",
  weakness: "My weak spots",
};

export const NOTE_MODE_HINT: Record<NoteMode, string> = {
  full: "Teaches the chapter from the beginning: meaning, why it works, equations, examples, exam use and practice.",
  last_minute: "Only what you must remember: key definitions, formulas, exceptions and exam traps.",
  formula_sheet: "A compact reference: every required equation and definition with its symbols, units and conditions.",
  weakness: "Built around what you got wrong or found hard, re-taught a different way, with targeted practice.",
};

export const SUBJECTS = ["math", "physics", "chemistry", "economics", "english", "general"] as const;
export type Subject = (typeof SUBJECTS)[number];

/** Subject from the course name (and code), e.g. "Calculus II" → math, "9702 Physics" → physics. */
export function subjectOf(name: string, code = ""): Subject {
  const s = `${name} ${code}`.toLowerCase();
  if (/calculus|math|algebra|statistic|9709|further/.test(s)) return "math";
  if (/physic|9702/.test(s)) return "physics";
  if (/chem|9701/.test(s)) return "chemistry";
  if (/econ|9708/.test(s)) return "economics";
  if (/english|literature|language/.test(s)) return "english";
  return "general";
}

export const CALLOUT_KINDS = [
  "definition",
  "formula",
  "key",
  "example",
  "misconception",
  "exam",
  "tip",
  "diagram",
  "details",
  "practice",
  "solution",
  "missing",
] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

export type NoteBlock =
  | { type: "md"; text: string }
  | { type: "callout"; kind: CalloutKind; title: string; blocks: NoteBlock[] }
  | { type: "plot"; spec: PlotSpec | null; raw: string };

export interface PlotSpec {
  /** One or more functions of x in mathjs syntax, e.g. "x^2", "sin(x)". */
  fn: string[];
  x: [number, number];
  y?: [number, number];
  title?: string;
  labels?: string[];
}

export interface NoteSection {
  /** Heading text without the "## ". */
  title: string;
  /** Markdown between this heading and the next "## " (exclusive). */
  body: string;
}

export interface ParsedNote {
  /** Text before the first "## " heading (title, scope line). */
  preamble: string;
  sections: NoteSection[];
}

/** Split a note into its "## " sections (headings inside code fences don't count). */
export function splitSections(md: string): ParsedNote {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const sections: NoteSection[] = [];
  const pre: string[] = [];
  let cur: { title: string; lines: string[] } | null = null;
  let fence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = !fence && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      if (cur) sections.push({ title: cur.title, body: cur.lines.join("\n").trim() });
      cur = { title: h[1]!, lines: [] };
    } else if (cur) cur.lines.push(line);
    else pre.push(line);
  }
  if (cur) sections.push({ title: cur.title, body: cur.lines.join("\n").trim() });
  return { preamble: pre.join("\n").trim(), sections };
}

export function joinSections(note: ParsedNote): string {
  return [note.preamble, ...note.sections.map((s) => `## ${s.title}\n\n${s.body}`)].filter((x) => x.trim()).join("\n\n") + "\n";
}

/** Replace section `index` (0-based) with a new "## …" section text (its heading may change). */
export function replaceSection(md: string, index: number, sectionMd: string): string {
  const note = splitSections(md);
  const fresh = splitSections(sectionMd).sections[0];
  if (!fresh || index < 0 || index >= note.sections.length) return md;
  note.sections[index] = fresh;
  return joinSections(note);
}

const isKind = (k: string): k is CalloutKind => (CALLOUT_KINDS as readonly string[]).includes(k);

/** Parse a section body into Markdown runs, callouts (nested) and plots. Unknown callout kinds stay Markdown. */
export function parseBlocks(md: string): NoteBlock[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  function parse(inside: boolean): NoteBlock[] {
    const out: NoteBlock[] = [];
    let buf: string[] = [];
    const flush = () => {
      const t = buf.join("\n");
      if (t.trim()) out.push({ type: "md", text: t });
      buf = [];
    };
    while (i < lines.length) {
      const line = lines[i]!;
      if (/^\s*```plot\s*$/.test(line)) {
        flush();
        const raw: string[] = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) raw.push(lines[i++]!);
        i++;
        out.push({ type: "plot", spec: parsePlot(raw.join("\n")), raw: raw.join("\n") });
        continue;
      }
      if (/^\s*```/.test(line)) {
        // An ordinary code fence: copied through untouched.
        buf.push(line);
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) buf.push(lines[i++]!);
        if (i < lines.length) buf.push(lines[i++]!);
        continue;
      }
      const open = /^\s*:::\s*([a-z]+)\s*(.*)$/i.exec(line);
      if (open && isKind(open[1]!.toLowerCase())) {
        flush();
        i++;
        const blocks = parse(true);
        out.push({ type: "callout", kind: open[1]!.toLowerCase() as CalloutKind, title: open[2]!.trim(), blocks });
        continue;
      }
      if (/^\s*:::\s*$/.test(line)) {
        i++;
        if (inside) {
          flush();
          return out;
        }
        continue; // a stray closer
      }
      buf.push(line);
      i++;
    }
    flush();
    return out;
  }
  return parse(false);
}

export function parsePlot(raw: string): PlotSpec | null {
  try {
    const v = JSON.parse(raw) as { fn: string | string[]; x: [number, number]; y?: [number, number]; title?: unknown; labels?: unknown };
    const fns = Array.isArray(v.fn) ? v.fn : [v.fn];
    if (!fns.length || fns.length > 4 || fns.some((f) => typeof f !== "string" || f.length > 200)) return null;
    if (!Array.isArray(v.x) || v.x.length !== 2 || !v.x.every(Number.isFinite) || v.x[0] >= v.x[1]) return null;
    if (v.y && (!Array.isArray(v.y) || v.y.length !== 2 || !v.y.every(Number.isFinite) || v.y[0] >= v.y[1])) return null;
    return {
      fn: fns,
      x: v.x,
      y: v.y,
      title: typeof v.title === "string" ? v.title.slice(0, 120) : undefined,
      labels: Array.isArray(v.labels) ? v.labels.slice(0, 4).map(String) : undefined,
    };
  } catch {
    return null;
  }
}

/** Plain text of a section (for tutor context and flashcards): markup removed, callout titles kept. */
export function sectionPlainText(section: NoteSection): string {
  return `${section.title}\n\n${section.body}`
    .replace(/^\s*:::\s*([a-z]+)\s*(.*)$/gim, (_m, k: string, t: string) => (t ? `${k}: ${t}` : `${k}:`))
    .replace(/^\s*:::\s*$/gm, "")
    .replace(/```plot[\s\S]*?```/g, "[graph]")
    .replace(/\s*\[S\d+\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Quality report stored with a generated note (all checks run on this Mac, no AI). */
export interface NoteQuality {
  checkedAt: string;
  /** Syllabus subsections in scope with no section in the note. */
  missingTopics: string[];
  /** Excluded subsections that still appear. */
  excludedPresent: string[];
  /** Subsections whose material couldn't be found or read (should be named in the note as gaps). */
  sourceGaps: string[];
  /** LaTeX that doesn't render. */
  notationErrors: string[];
  /** Display formulas with no explanation of their symbols nearby. */
  undefinedSymbols: string[];
  /** Physics/chemistry formulas with no units or conditions nearby. */
  missingUnits: string[];
  /** Citations removed because they named no supplied source. */
  droppedCitations: number;
  /** Paragraphs repeated almost word for word. */
  repeated: string[];
  /** Practice questions whose solution isn't hidden in a :::solution block. */
  unhiddenSolutions: number;
  /** Long passages copied word for word from a source. */
  copiedPassages: number;
}

export function qualityIssueCount(q: NoteQuality | null | undefined): number {
  if (!q) return 0;
  return (
    q.missingTopics.length +
    q.excludedPresent.length +
    q.notationErrors.length +
    q.undefinedSymbols.length +
    q.missingUnits.length +
    q.repeated.length +
    q.unhiddenSolutions +
    q.copiedPassages
  );
}

/** Per-subsection coverage of the student's materials, shown with the note. */
export interface NoteCoverageItem {
  topicId: number | null;
  title: string;
  /** Section number from the title, e.g. "2.1". */
  number: string;
  excluded: boolean;
  /** Excerpts used, by kind of material. */
  textbook: number;
  notebook: number;
  worksheet: number;
  /** Textbook page labels for this subsection. */
  pages: string[];
  /** Textbook pages that exist but aren't verified (kept out of AI input). */
  unverifiedPages: string[];
  openMistakes: number;
}
