/**
 * Prompts for revision-guide notes: one per mode, specialised by subject, written
 * to teach (meaning → why → equations → example → exam use), grounded in the
 * student's own materials, and in the block syntax the app renders (see shared/notes.ts).
 */
import type { NoteMode, Subject } from "../../shared/notes";
import { NOTE_MODE_LABEL } from "../../shared/notes";
import { SOURCE_RULES, formatSourcesBlock } from "../tutor";
import { END, type GatheredSources } from "./gather";

const SYNTAX = `OUTPUT FORMAT (the app renders this; follow it exactly)
- Start with one line "# <chapter title>" then at most two short lines: what the chapter is about and, if relevant, what is excluded.
- One "## " section per syllabus subsection, titled with its number and name, e.g. "## 2.1 The Blackbody Radiation", in syllabus order. Never put "## " anywhere else.
- Inside sections use "### " sub-headings, short paragraphs, bullet lists and GFM tables. No walls of text: at most 4 sentences per paragraph.
- Callout blocks: a line ":::kind Title", the content, then a line ":::" on its own. Kinds:
  definition (precise definition of one term; title = the term), formula (one equation or a small group; then a "where" list giving every symbol, its meaning and SI unit, then "Valid when:" conditions), key (an essential idea or law), example (a short worked example, numbered steps), misconception (a common wrong idea and the correct one), exam (how it is tested / what examiners want), tip (memory aid), diagram (describe a figure precisely: axes, shape, labels, what it shows), details (a longer derivation or explanation the student can expand), practice (a question; put its worked solution in a nested ":::solution" block before the closing ":::"), missing (a concept the student's materials don't cover or couldn't be read; say what to check).
- Function graphs: a fenced block \`\`\`plot with JSON like {"fn":["x^2"],"x":[-3,3],"title":"…","labels":["y = x^2"]} (mathjs syntax, 1–4 functions of x). Use it for graphs whose shape matters (e.g. intensity vs wavelength, decay curves, f(x) sketches). Otherwise describe the graph in a :::diagram block.
- Maths: LaTeX only, $…$ inline and $$…$$ display (display maths on its own lines). Define every symbol the first time it appears. Never use \\( \\) or \\[ \\]. Units in SI with \\, between number and unit, e.g. $3.0\\times10^{8}\\,\\text{m s}^{-1}$.
- Citations: cite excerpts as [S#] right after the statement they support. Every definition and formula that comes from the student's materials must carry its citation.`;

const SUBJECT: Record<Subject, string> = {
  math: `SUBJECT: MATHEMATICS
- For each method: what it does, WHEN to use it (recognition cues), the steps, special cases and traps.
- Formulas and identities in formula blocks with their conditions (domain, convergence, restrictions).
- Show representative question types, each with a worked example, then practice questions of increasing difficulty (easy → exam-hard).`,
  physics: `SUBJECT: PHYSICS
- Physical intuition FIRST (what is happening and why), then the law/equation.
- Precise definitions. State assumptions and the conditions an equation needs. Derivations only where the syllabus expects them (put them in :::details).
- Units and sign conventions for every quantity. Important graphs: shape, gradient/area meaning, how to read them.
- Include both conceptual and numerical question types.`,
  chemistry: `SUBJECT: CHEMISTRY
- Precise definitions. Explain trends and reactions (why), with conditions, reagents and exceptions.
- Balanced equations with state symbols where relevant; ionic equations where the syllabus uses them.
- Comparison tables (e.g. properties across a group, ligand types, oxidation states).
- Memory techniques in :::tip blocks; common examination mistakes in :::misconception blocks.`,
  economics: `SUBJECT: ECONOMICS
- Priorities, in order: essential definitions (precise, exam wording); the important graphs and what they show; formulas and WHEN to use each (e.g. midpoint elasticity); differences between similar concepts; common exam traps; relationships between economic variables (direction and why).
- Concept before memorisation: what it means and why it works, then the definition to learn.
- Every graph: a :::diagram block naming the axes (P and Q, or the variables used), each curve and its slope, the equilibrium, what shifts and why, and any areas (consumer/producer surplus, tax revenue, deadweight loss). Use a plot block when a shape matters (e.g. linear demand with elasticity regions, total revenue against quantity).
- Cause-and-effect chains as numbered steps. Always say whether something is a SHIFT of a curve or a MOVEMENT ALONG it.
- Comparison tables for concepts students confuse (e.g. change in demand vs change in quantity demanded; normal vs inferior goods; substitutes vs complements; elastic vs inelastic; short run vs long run).
- Leave out the textbook's anecdotes, case-study boxes and repeated explanations, but never an examinable concept they illustrate (keep the concept, drop the story).
- Application questions in realistic situations. Practice includes SABIS-style multiple choice (4 options) with the answer and why each other option is wrong inside the hidden :::solution, and short written questions graded [G]/[T].`,

  english: `SUBJECT: ENGLISH
- Themes, literary techniques (named, with effect), character analysis.
- Quotations only from the supplied excerpts, short, cited. Essay structure and exam-writing technique with a model paragraph.`,
  general: `SUBJECT
- Precise definitions, explanations of why, worked examples and exam use.`,
};

const MODE: Record<NoteMode, string> = {
  full: `MODE: FULL CHAPTER EXPLANATION — teach the chapter to a student who has not studied it.
For EVERY in-scope subsection, in this order where it applies:
1. Intuition: what it is about and why it matters (2–4 sentences).
2. :::definition blocks for every term the subsection introduces.
3. The core ideas and laws (:::key), explained: what they mean and WHY they hold.
4. :::formula blocks for every required equation: each symbol, its unit, conditions of use.
5. A graph or diagram where the topic has one (plot or :::diagram).
6. :::misconception blocks for the common wrong ideas.
7. One short :::example worked step by step.
8. :::exam: how it is tested (question types, command words, typical marks).
9. 2–3 :::practice questions, increasing in difficulty, each with a hidden :::solution.
End with "## Chapter summary": a table of the chapter's key results, and a short list of links between subsections.
For economics, also end with "## Chapter quiz": 6–8 mixed questions (mostly multiple choice, some short written), each a :::practice block with its hidden :::solution explaining the right answer and why each other option is wrong.
Do not include history beyond one clause, and nothing outside the student's syllabus.`,
  last_minute: `MODE: LAST-MINUTE REVISION — only what must be remembered the night before.
Per in-scope subsection: the essential :::definition blocks (one line each), the :::formula blocks (symbols/units/conditions as a compact list), exceptions and special cases, and 2–4 exam traps as :::misconception. No explanations of why, no worked examples, no practice. Tight bullet points.
End with "## Final checklist": a checklist of everything to be able to do.`,
  formula_sheet: `MODE: FORMULA & DEFINITION SHEET — a compact reference, nothing else.
Per in-scope subsection: a GFM table of formulas with columns | Formula | Symbols (meaning, unit) | Conditions |, then a table of definitions | Term | Definition |, then constants and standard values if any. No prose, no examples, no practice. Every formula in LaTeX inside the table cell.
End with "## All formulas at a glance": one table of every formula in the chapter.`,
  weakness: `MODE: PERSONALISED WEAKNESS REVIEW — built around the student's own mistakes listed in <mistakes>.
Start each in-scope subsection that has a mistake with what went wrong and why the wrong idea is tempting (:::misconception), then re-teach the correct idea a DIFFERENT way from a textbook explanation (analogy, picture, or contrasting example), then a :::key with the rule to remember, then 2–3 targeted :::practice questions that would catch the same mistake (hidden :::solution).
Subsections with no recorded mistakes get only a 3-line "check yourself" list of the most commonly misunderstood points.
If there are no recorded mistakes at all, say so in one line and focus on the misconceptions examiners report most for this chapter.`,
};

export function noteSystemPrompt(courseContextLines: string[], subject: Subject, mode: NoteMode): string {
  return [
    "You write revision guides for one Grade 12 student. Your notes must TEACH the material accurately and be good enough to be the student's main revision resource. Accuracy matters more than length: never state a formula, constant or fact you are not sure of; if unsure, say so in a :::missing block.",
    ...courseContextLines,
    "",
    MODE[mode],
    "",
    SUBJECT[subject],
    "",
    SYNTAX,
    "",
    "PRIORITIES",
    "- The student's own notebook/class notes and worksheets show what their teacher emphasises and how it is examined: follow their notation, emphasis and methods. Use the textbook excerpts for completeness and accuracy, and reliable subject knowledge where both are silent (then don't cite).",
    "- Cover every in-scope subsection listed in <scope>, even if the notebook mentions it only briefly. Never cover excluded subsections.",
    "- If material for an important concept is missing or marked unreadable, still teach it from subject knowledge AND add a :::missing block naming the textbook pages to check.",
    "- Avoid repeating the same explanation in two places.",
    "",
    "RULES",
    SOURCE_RULES,
  ].join("\n");
}

export function noteUserPrompt(g: GatheredSources, mode: NoteMode, focus: string): string {
  const scope = g.topics
    .map((t, i) => {
      const c = g.coverage[i]!;
      if (t.excluded) return `- EXCLUDED: ${t.title} (${t.excludedWhy}) — do not cover`;
      const gaps = c.unverifiedPages.length ? `; textbook pages ${c.unverifiedPages.join(", ")} could not be read reliably — name them in a :::missing block if you rely on them` : "";
      const none = c.textbook + c.notebook + c.worksheet === 0 ? "; NO material was found for this subsection — teach it from subject knowledge and add a :::missing block" : "";
      return `- ${t.title}: textbook pages ${c.pages.filter((p) => !c.unverifiedPages.includes(p)).join(", ") || "none"}${gaps}${none}`;
    })
    .join("\n");
  const kindLabel = (i: number) => {
    const k = g.kinds[i]!;
    const where = g.topicOf[i] === END ? "chapter exercises" : g.topicOf[i]! >= 0 ? g.topics[g.topicOf[i]!]!.title : "whole chapter";
    return `${k === "notebook" ? "student's notebook/class notes" : k === "worksheet" ? "worksheet/questions" : "textbook"} · ${where}`;
  };
  const labelled = g.sources.map((s, i) => ({ ...s, section: `${kindLabel(i)}${s.section ? ` · ${s.section}` : ""}` }));
  const sourcesBlock = formatSourcesBlock(labelled, g.texts.map((t) => t.slice(0, 2400)));
  return [
    sourcesBlock || "(No excerpts were found in the student's materials for this chapter: write from subject knowledge and say so at the top.)",
    "",
    "<scope>",
    `Chapter: ${g.chapterTitle}`,
    g.exam ? `Exam: ${g.exam.title} on ${g.exam.date}` : "",
    scope,
    "</scope>",
    mode === "weakness" || g.mistakes.length
      ? `<mistakes>\n${g.mistakes.length ? g.mistakes.map((m) => `- [${m.topic || "chapter"}] ${m.summary}${m.detail ? ` — ${m.detail}` : ""}`).join("\n") : "(none recorded)"}\n</mistakes>`
      : "",
    "",
    "<request>",
    `Write: ${NOTE_MODE_LABEL[mode]} for "${g.chapterTitle}".`,
    focus ? `The student adds: ${focus}` : "",
    "</request>",
  ]
    .filter((x) => x !== "")
    .join("\n");
}

/** One section only (regenerate or "more detail"): same rules, scope narrowed to that subsection. */
export function sectionUserPrompt(g: GatheredSources, mode: NoteMode, sectionTitle: string, current: string, ask: "regenerate" | "more_detail", focus: string) {
  const base = noteUserPrompt(g, mode, focus);
  return [
    base,
    "",
    "<section_request>",
    ask === "more_detail"
      ? `Rewrite ONLY the section "${sectionTitle}" with MORE DETAIL: deeper explanation of why, more worked examples and practice, every symbol defined. Keep what is correct in the current version.`
      : `Write ONLY the section "${sectionTitle}" again, better: complete, accurate, well structured.`,
    `Return exactly one "## ${sectionTitle}" section and nothing else.`,
    "<current_section>",
    current.slice(0, 8000),
    "</current_section>",
    "</section_request>",
  ].join("\n");
}
