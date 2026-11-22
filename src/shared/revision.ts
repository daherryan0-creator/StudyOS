/**
 * Exam Tomorrow: build and adapt a time-boxed revision schedule.
 * Pure functions (no I/O) shared by the server, the web app and tests.
 *
 * Principles (from the student): understanding before practice, then independent
 * solving with optional hints; weakest material first; the schedule adapts to how
 * each block went and to the time actually left.
 */

export const REVISION_PHASES = ["understand", "practice", "mistakes", "final_review"] as const;
export type RevisionPhase = (typeof REVISION_PHASES)[number];
export const REVISION_PHASE_LABEL: Record<RevisionPhase, string> = {
  understand: "Understand",
  practice: "Practice on your own",
  mistakes: "Fix past mistakes",
  final_review: "Final mixed review",
};

export const BLOCK_STATUSES = ["todo", "done", "skipped"] as const;
export type BlockStatus = (typeof BLOCK_STATUSES)[number];

/** Confidence after a block: 1 = lost, 5 = could teach it. */
export const CONFIDENCE_LABEL: Record<number, string> = {
  1: "Lost",
  2: "Shaky",
  3: "Getting there",
  4: "Solid",
  5: "Could teach it",
};

export interface RevisionUnit {
  /** Stable key, e.g. "chapter:12", "topic:40", "weak:Projectiles". */
  key: string;
  label: string;
  chapterId: number | null;
  topicId: number | null;
  /** Student flagged it as weak. */
  weak: boolean;
  /** Higher = needs more time. */
  weight: number;
}

export interface PlannedBlock {
  phase: RevisionPhase;
  unitKey: string | null;
  label: string;
  chapterId: number | null;
  topicId: number | null;
  minutes: number;
  status: BlockStatus;
  /** Why this block exists or changed (shown to the student). */
  reason: string;
  /** Practice style: hints-first guided solving for shaky material. */
  guided: boolean;
  confidence: number | null;
}

const WEAK_REASON = "You marked this as a weak spot.";
const SKIPPED_TO_FIT = "Skipped to fit the time left.";
const round5 = (m: number) => Math.max(5, Math.round(m / 5) * 5);

/** Weight from topic statuses, weak flag and open mistakes. */
export function unitWeight(input: { weak: boolean; statuses: string[]; openMistakes: number }): number {
  const S: Record<string, number> = { not_started: 1, learning: 0.8, reviewing: 0.45, confident: 0.15 };
  const base = input.statuses.length ? input.statuses.reduce((n, s) => n + (S[s] ?? 0.7), 0) / input.statuses.length : 0.7;
  return Math.round((base + (input.weak ? 1.5 : 0) + Math.min(1, input.openMistakes * 0.3)) * 100) / 100;
}

function block(phase: RevisionPhase, u: RevisionUnit | null, minutes: number, reason: string, guided: boolean): PlannedBlock {
  return {
    phase,
    unitKey: u?.key ?? null,
    label: u?.label ?? "",
    chapterId: u?.chapterId ?? null,
    topicId: u?.topicId ?? null,
    minutes,
    status: "todo",
    reason,
    guided,
    confidence: null,
  };
}

/**
 * Build the schedule. Per unit: an "understand" block (~60%) then "practice" (~40%),
 * weakest units first. Reserves time for past mistakes (if any) and a final mixed review.
 * If time is too short, the lowest-weight units are listed as skipped (never silently dropped).
 */
export function buildSchedule(units: RevisionUnit[], totalMinutes: number, openMistakes: number): PlannedBlock[] {
  const blocks: PlannedBlock[] = [];
  const total = Math.max(15, Math.round(totalMinutes));
  const finalReview = total >= 90 ? round5(Math.min(40, total * 0.1)) : 0;
  const mistakes = openMistakes > 0 && total >= 60 ? round5(Math.min(30, total * 0.08)) : 0;
  const pool = total - finalReview - mistakes;

  const ordered = [...units].sort((a, b) => b.weight - a.weight || Number(b.weak) - Number(a.weak));
  // Keep as many units as can get at least 20 minutes each.
  const fit = Math.max(1, Math.min(ordered.length, Math.floor(pool / 20)));
  const kept = ordered.slice(0, fit);
  const dropped = ordered.slice(fit);
  const weightSum = kept.reduce((n, u) => n + Math.max(0.1, u.weight), 0);

  for (const u of kept) {
    const share = (pool * Math.max(0.1, u.weight)) / weightSum;
    const why = u.weak ? WEAK_REASON : u.weight >= 0.8 ? "Not yet secure." : "Quick consolidation.";
    if (share < 25) {
      blocks.push(block("understand", u, round5(share), `${why} Short on time: understand it, then try one question.`, false));
      continue;
    }
    blocks.push(block("understand", u, round5(share * 0.6), why, false));
    blocks.push(block("practice", u, round5(share * 0.4), "Solve on your own; ask for a hint only if stuck.", u.weak));
  }
  if (mistakes)
    blocks.push({
      ...block("mistakes", null, mistakes, `You have ${openMistakes} open mistake${openMistakes === 1 ? "" : "s"} in this course.`, false),
      label: "Your open mistakes",
    });
  if (finalReview)
    blocks.push({
      ...block("final_review", null, finalReview, "Mixed exam-style questions across everything covered.", false),
      label: "Everything covered",
    });
  const fitted = fitToTime(blocks, total);
  for (const u of dropped)
    fitted.push({ ...block("understand", u, 10, "Not enough time: skim your summary of this if you can.", false), status: "skipped" });
  return fitted;
}

/**
 * Make the remaining ("todo") blocks fit the minutes left. Over budget: shrink long
 * blocks from the end (lowest priority) down to 15 min, then skip trailing blocks —
 * never the understand block of a weak unit. Under budget: spare time goes to the
 * final review (or the last practice block).
 */
export function fitToTime(blocks: PlannedBlock[], minutesLeft: number): PlannedBlock[] {
  const out = blocks.map((b) => ({ ...b }));
  const todo = () => out.filter((b) => b.status === "todo");
  const used = () => todo().reduce((n, b) => n + b.minutes, 0);
  let over = used() - minutesLeft;

  for (let i = out.length - 1; i >= 0 && over > 0; i--) {
    const b = out[i]!;
    if (b.status !== "todo" || b.minutes <= 15) continue;
    const cut = Math.min(b.minutes - 15, Math.ceil(over / 5) * 5);
    b.minutes -= cut;
    over -= cut;
  }
  for (let i = out.length - 1; i >= 0 && over > 0; i--) {
    const b = out[i]!;
    if (b.status !== "todo") continue;
    if (b.phase === "understand" && b.reason.startsWith(WEAK_REASON)) continue;
    b.status = "skipped";
    b.reason = SKIPPED_TO_FIT;
    over -= b.minutes;
  }
  // More time than planned: bring back blocks that were skipped only to fit, in order.
  for (const b of out) {
    if (b.status !== "skipped" || !b.reason.startsWith(SKIPPED_TO_FIT)) continue;
    if (used() + b.minutes > minutesLeft) break;
    b.status = "todo";
    b.reason = "Back in the plan: you have more time.";
  }
  const spare = minutesLeft - used();
  if (spare >= 10) {
    const target = todo().find((b) => b.phase === "final_review") ?? [...todo()].reverse().find((b) => b.phase === "practice");
    if (target) target.minutes += Math.floor(spare / 5) * 5;
  }
  return out;
}

/**
 * Adapt after a block is finished with a confidence rating (1–5).
 * - Understanding rated 1–2: add a short re-learn block right after it and make
 *   that unit's practice guided (hints first).
 * - Practice rated 1–2: add a guided second attempt after the next block.
 * - Rated 5: shorten that unit's remaining blocks; the freed time goes elsewhere.
 * Then re-fit everything to the minutes left.
 */
export function applyFeedback(blocks: PlannedBlock[], index: number, confidence: number, minutesLeft: number): PlannedBlock[] {
  const out = blocks.map((b) => ({ ...b }));
  const done = out[index];
  if (!done) return out;
  done.status = "done";
  done.confidence = confidence;
  const sameUnit = (b: PlannedBlock) => done.unitKey !== null && b.unitKey === done.unitKey && b.status === "todo";

  if (confidence <= 2 && done.unitKey) {
    if (done.phase === "understand") {
      out.splice(index + 1, 0, {
        ...done,
        minutes: 15,
        status: "todo",
        confidence: null,
        reason: `Added: you rated the first pass "${CONFIDENCE_LABEL[confidence]}". Rebuild it from the basics with a worked example.`,
      });
      for (const b of out) if (sameUnit(b) && b.phase === "practice") b.guided = true;
    } else if (done.phase === "practice") {
      out.splice(Math.min(out.length, index + 2), 0, {
        ...done,
        minutes: 15,
        status: "todo",
        guided: true,
        confidence: null,
        reason: `Added: second attempt after "${CONFIDENCE_LABEL[confidence]}". Hints first, then a fresh question.`,
      });
    }
  } else if (confidence === 5 && done.unitKey) {
    for (const b of out)
      if (sameUnit(b) && b.minutes > 10) {
        b.minutes = Math.max(10, round5(b.minutes * 0.6));
        b.reason = "Shortened: you rated this unit 'Could teach it'.";
      }
  }
  return fitToTime(out, minutesLeft);
}

/** Indexes after which a 5-minute break is suggested (~every 50 minutes of work). */
export function breakAfter(blocks: { minutes: number; status: BlockStatus }[]): Set<number> {
  const s = new Set<number>();
  let run = 0;
  blocks.forEach((b, i) => {
    if (b.status === "skipped") return;
    run += b.minutes;
    if (run >= 50) {
      s.add(i);
      run = 0;
    }
  });
  return s;
}
