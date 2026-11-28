/**
 * Renders a generated note as a revision guide: contents, numbered sections with
 * definition / formula / example / misconception / exam callouts, collapsible
 * details, practice questions with hidden solutions, function graphs, clickable
 * citations, and per-section study actions. Prints cleanly (Export PDF).
 */
import clsx from "clsx";
import { compile } from "mathjs";
import {
  AlertTriangle,
  BookOpen,
  Brain,
  ChevronDown,
  FileQuestion,
  HelpCircle,
  Layers,
  Lightbulb,
  ListPlus,
  MessageCircleQuestion,
  RefreshCw,
  Sigma,
  Sparkles,
  Target,
  ZoomIn,
} from "lucide-react";
import { memo, useMemo, useState, type ReactNode } from "react";
import type { RevisionNote } from "@shared/api";
import { parseBlocks, qualityIssueCount, splitSections, type CalloutKind, type NoteBlock, type NoteSection, type PlotSpec } from "@shared/notes";
import { Markdown, withCitationLinks } from "./Markdown";
import { Spinner } from "./ui";

export type SectionAction = "explain" | "quiz" | "practice" | "flashcards" | "confused" | "revision" | "more_detail" | "regenerate";

const CALLOUT: Record<CalloutKind, { label: string; icon: ReactNode }> = {
  definition: { label: "Definition", icon: <BookOpen size={15} /> },
  formula: { label: "Formula", icon: <Sigma size={15} /> },
  key: { label: "Key idea", icon: <Lightbulb size={15} /> },
  example: { label: "Worked example", icon: <FileQuestion size={15} /> },
  misconception: { label: "Common mistake", icon: <AlertTriangle size={15} /> },
  exam: { label: "In the exam", icon: <Target size={15} /> },
  tip: { label: "Memory tip", icon: <Brain size={15} /> },
  diagram: { label: "Diagram", icon: <ZoomIn size={15} /> },
  details: { label: "More detail", icon: <ChevronDown size={15} /> },
  practice: { label: "Practice", icon: <MessageCircleQuestion size={15} /> },
  solution: { label: "Solution", icon: <Lightbulb size={15} /> },
  missing: { label: "Check your materials", icon: <HelpCircle size={15} /> },
};

/** "$$…$$" on a line of its own is display maths: give it its own block so it isn't read as inline maths. */
/**
 * Normalise model Markdown: display maths on its own lines, and a plain line right after a list
 * (e.g. "Valid when: …" after a formula's symbol list) starts a new paragraph instead of being
 * folded into the last bullet by Markdown's lazy continuation.
 */
export const displayMath = (md: string) =>
  md
    .replace(/^[ \t]*\$\$(.+?)\$\$[ \t]*$/gm, (_m, tex: string) => `\n$$\n${tex.trim()}\n$$\n`)
    .replace(/^([ \t]*(?:[-*+]|\d+[.)])[ \t].*)\n(?=[^\s\-*+\d|>])/gm, "$1\n\n");

const slug = (s: string, i: number) => `sec-${i}-${s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;

export function NoteGuide({
  note,
  busySection,
  onAction,
}: {
  note: RevisionNote;
  busySection: number | null;
  onAction: (action: SectionAction, index: number, section: NoteSection) => void;
}) {
  const parsed = useMemo(() => splitSections(note.content), [note.content]);
  const cite = (md: string) => withCitationLinks(displayMath(md), note.sources);
  return (
    <div className="guide">
      {parsed.preamble && (
        <div className="guide-preamble">
          <Markdown source={cite(parsed.preamble)} />
        </div>
      )}
      {parsed.sections.length > 2 && (
        <nav className="guide-toc no-print" aria-label="Contents">
          <div className="guide-toc-title">Contents</div>
          <ol>
            {parsed.sections.map((s, i) => (
              <li key={i}>
                <a href={`#${slug(s.title, i)}`}>{s.title}</a>
              </li>
            ))}
          </ol>
        </nav>
      )}
      {parsed.sections.map((s, i) => (
        <section key={`${i}-${s.title}`} id={slug(s.title, i)} className={clsx("guide-section", busySection === i && "busy")}>
          <header className="guide-section-head">
            <h2>{s.title}</h2>
            <SectionTools busy={busySection === i} disabled={busySection !== null} onAction={(a) => onAction(a, i, s)} ai={note.origin === "ai"} />
          </header>
          <Blocks blocks={parseBlocks(s.body)} cite={cite} />
        </section>
      ))}
    </div>
  );
}

function SectionTools({ busy, disabled, ai, onAction }: { busy: boolean; disabled: boolean; ai: boolean; onAction: (a: SectionAction) => void }) {
  const [open, setOpen] = useState(false);
  const item = (a: SectionAction, label: string, icon: ReactNode) => (
    <button
      type="button"
      className="guide-tool"
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        onAction(a);
      }}
    >
      {icon} {label}
    </button>
  );
  return (
    <div className="guide-tools no-print">
      {busy && <Spinner />}
      {item("explain", "Explain further", <Sparkles size={14} />)}
      {item("quiz", "Quiz me", <MessageCircleQuestion size={14} />)}
      {item("practice", "Practice question", <FileQuestion size={14} />)}
      <button type="button" className="guide-tool" aria-expanded={open} onClick={() => setOpen((v) => !v)} disabled={disabled}>
        More <ChevronDown size={14} />
      </button>
      {open && (
        <div className="guide-menu" role="menu">
          {item("confused", "I don't understand this", <HelpCircle size={14} />)}
          {item("flashcards", "Generate flashcards", <Layers size={14} />)}
          {item("revision", "Add to my revision list", <ListPlus size={14} />)}
          {ai && item("more_detail", "Rewrite with more detail", <ZoomIn size={14} />)}
          {ai && item("regenerate", "Regenerate this section", <RefreshCw size={14} />)}
        </div>
      )}
    </div>
  );
}

const Blocks = memo(function Blocks({ blocks, cite }: { blocks: NoteBlock[]; cite: (md: string) => string }) {
  return (
    <>
      {blocks.map((b, i) =>
        b.type === "md" ? (
          <Markdown key={i} source={cite(b.text)} />
        ) : b.type === "plot" ? (
          <Plot key={i} spec={b.spec} raw={b.raw} />
        ) : (
          <Callout key={i} kind={b.kind} title={b.title} blocks={b.blocks} cite={cite} />
        ),
      )}
    </>
  );
});

function Callout({ kind, title, blocks, cite }: { kind: CalloutKind; title: string; blocks: NoteBlock[]; cite: (md: string) => string }) {
  const meta = CALLOUT[kind];
  if (kind === "details")
    return (
      <details className="callout details">
        <summary>
          {meta.icon} {title || meta.label}
        </summary>
        <div className="callout-body">
          <Blocks blocks={blocks} cite={cite} />
        </div>
      </details>
    );
  if (kind === "practice") return <Practice title={title} blocks={blocks} cite={cite} />;
  return (
    <div className={clsx("callout", kind)}>
      <div className="callout-head">
        {meta.icon}
        <span className="callout-kind">{meta.label}</span>
        {title && <span className="callout-title">{title}</span>}
      </div>
      <div className="callout-body">
        <Blocks blocks={blocks} cite={cite} />
      </div>
    </div>
  );
}

function Practice({ title, blocks, cite }: { title: string; blocks: NoteBlock[]; cite: (md: string) => string }) {
  const [shown, setShown] = useState(false);
  const question = blocks.filter((b) => !(b.type === "callout" && b.kind === "solution"));
  const solution = blocks.find((b): b is Extract<NoteBlock, { type: "callout" }> => b.type === "callout" && b.kind === "solution");
  return (
    <div className="callout practice">
      <div className="callout-head">
        {CALLOUT.practice.icon}
        <span className="callout-kind">Practice</span>
        {title && <span className="callout-title">{title}</span>}
      </div>
      <div className="callout-body">
        <Blocks blocks={question} cite={cite} />
        {solution && (
          <>
            <button type="button" className="btn ghost small no-print" onClick={() => setShown((v) => !v)}>
              {shown ? "Hide solution" : "Show solution"}
            </button>
            <div className={clsx("solution", !shown && "hidden-solution")}>
              <div className="callout-kind">Solution</div>
              <Blocks blocks={solution.blocks} cite={cite} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** A function graph drawn from the note's plot spec (mathjs expressions only; nothing else runs). */
function Plot({ spec, raw }: { spec: PlotSpec | null; raw: string }) {
  const data = useMemo(() => {
    if (!spec) return null;
    try {
      const fns = spec.fn.map((f) => compile(f));
      const [x0, x1] = spec.x;
      const N = 240;
      const series = fns.map((f) => {
        const pts: [number, number][] = [];
        for (let k = 0; k <= N; k++) {
          const x = x0 + ((x1 - x0) * k) / N;
          const y = Number(f.evaluate({ x }));
          if (Number.isFinite(y)) pts.push([x, y]);
        }
        return pts;
      });
      const ys = series.flat().map((p) => p[1]);
      if (!ys.length) return null;
      let [y0, y1] = spec.y ?? [Math.min(...ys), Math.max(...ys)];
      if (y0 === y1) [y0, y1] = [y0 - 1, y1 + 1];
      return { series, x0, x1, y0, y1 };
    } catch {
      return null;
    }
  }, [spec]);
  if (!spec || !data) return <pre className="plot-fallback">{raw}</pre>;
  const W = 520,
    H = 280,
    P = 36;
  const sx = (x: number) => P + ((x - data.x0) / (data.x1 - data.x0)) * (W - 2 * P);
  const sy = (y: number) => H - P - ((Math.min(Math.max(y, data.y0), data.y1) - data.y0) / (data.y1 - data.y0)) * (H - 2 * P);
  const axisX = data.y0 <= 0 && data.y1 >= 0 ? sy(0) : H - P;
  const axisY = data.x0 <= 0 && data.x1 >= 0 ? sx(0) : P;
  return (
    <figure className="plot">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? `Graph of ${spec.fn.join(", ")}`}>
        <line x1={P} x2={W - P} y1={axisX} y2={axisX} className="plot-axis" />
        <line x1={axisY} x2={axisY} y1={P} y2={H - P} className="plot-axis" />
        <text x={P} y={H - P + 16} className="plot-tick">
          {+data.x0.toFixed(2)}
        </text>
        <text x={W - P} y={H - P + 16} className="plot-tick" textAnchor="end">
          {+data.x1.toFixed(2)}
        </text>
        {data.series.map((pts, i) => (
          <polyline key={i} className={`plot-line s${i}`} fill="none" points={pts.map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(" ")} />
        ))}
      </svg>
      {(spec.title || spec.labels?.length) && (
        <figcaption>
          {spec.title}
          {spec.labels?.length ? (
            <span className="plot-legend">
              {spec.labels.map((l, i) => (
                <span key={i} className={`s${i}`}>
                  {l}
                </span>
              ))}
            </span>
          ) : null}
        </figcaption>
      )}
    </figure>
  );
}

/** What the generated note covers, from which materials, and what the checks found. */
export function NoteReport({ note, onRecheck, checking }: { note: RevisionNote; onRecheck: () => void; checking: boolean }) {
  const q = note.quality;
  const issues = qualityIssueCount(q);
  if (note.origin !== "ai" || (!q && !note.coverage.length)) return null;
  const list = (title: string, items: string[]) =>
    items.length ? (
      <li>
        <b>{title}</b>
        <ul>
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </li>
    ) : null;
  return (
    <details className={clsx("note-report no-print", issues ? "warn" : "ok")} open={issues > 0}>
      <summary>
        {issues ? <AlertTriangle size={15} /> : <Target size={15} />} Quality check: {issues ? `${issues} thing${issues > 1 ? "s" : ""} to look at` : "no problems found"}
        {q && q.sourceGaps.length ? ` · ${q.sourceGaps.length} gap${q.sourceGaps.length > 1 ? "s" : ""} in your materials` : ""}
      </summary>
      {q && (
        <ul className="report-list">
          {list("Subsections not covered", q.missingTopics)}
          {list("Excluded subsections that still appear", q.excludedPresent)}
          {list("Maths that doesn't render", q.notationErrors)}
          {list("Formulas without their symbols explained", q.undefinedSymbols)}
          {list("Formulas without units or conditions", q.missingUnits)}
          {list("Repeated paragraphs", q.repeated)}
          {q.unhiddenSolutions ? (
            <li>
              <b>{q.unhiddenSolutions} practice question(s) show their answer</b>
            </li>
          ) : null}
          {q.copiedPassages ? (
            <li>
              <b>{q.copiedPassages} passage(s) copied word for word from a source</b>
            </li>
          ) : null}
          {q.droppedCitations ? <li>{q.droppedCitations} citation(s) removed because the source didn't support the sentence.</li> : null}
          {list("Gaps in your materials (check these pages yourself)", q.sourceGaps)}
        </ul>
      )}
      {note.coverage.length > 0 && (
        <table className="coverage-table">
          <thead>
            <tr>
              <th>Subsection</th>
              <th>Notebook</th>
              <th>Worksheets</th>
              <th>Textbook</th>
              <th>Pages</th>
            </tr>
          </thead>
          <tbody>
            {note.coverage.map((c, i) => (
              <tr key={i} className={c.excluded ? "excluded" : undefined}>
                <td>
                  {c.title}
                  {c.excluded && <span className="tag">excluded</span>}
                  {c.openMistakes > 0 && (
                    <span className="tag warn">
                      {c.openMistakes} mistake{c.openMistakes > 1 ? "s" : ""}
                    </span>
                  )}
                </td>
                <td>{c.excluded ? "–" : c.notebook}</td>
                <td>{c.excluded ? "–" : c.worksheet}</td>
                <td>{c.excluded ? "–" : c.textbook}</td>
                <td className="faint">
                  {c.excluded ? "" : c.pages.join(", ")}
                  {c.unverifiedPages.length > 0 && <div className="warn-text">unverified: {c.unverifiedPages.join(", ")}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="btn ghost small" onClick={onRecheck} disabled={checking}>
        {checking ? <Spinner /> : <RefreshCw size={14} />} Check again
      </button>
    </details>
  );
}
