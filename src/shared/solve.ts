/**
 * Guided solving: the student attempts a problem first, asks for hints one level
 * at a time, checks their working, and the outcome is recorded. Pure helpers shared
 * by the server, the web app and tests.
 */

/** Hint ladder, smallest help first. Level 4 is the full worked solution. */
export const HINT_LEVELS = [1, 2, 3, 4] as const;
export type HintLevel = (typeof HINT_LEVELS)[number];
export const HINT_LABEL: Record<HintLevel, string> = {
  1: "Which idea applies?",
  2: "Help me set it up",
  3: "Next step",
  4: "Show the full solution",
};
/** What the tutor is told to give at each level (never more). */
export const HINT_INSTRUCTION: Record<HintLevel, string> = {
  1: "HINT LEVEL 1: name the key idea, law or method that applies, in one or two sentences. No equations set up, no numbers worked.",
  2: "HINT LEVEL 2: help set the problem up: what to define, which equation or diagram to start from. Stop before solving anything.",
  3: "HINT LEVEL 3: give only the single next step after the student's latest correct working, then ask them to continue.",
  4: "FULL SOLUTION (the student asked for it): give the complete, clearly laid-out solution with each step justified and the final answer, then the key idea in one line.",
};

export const SOLVE_OUTCOMES = ["solved_alone", "solved_with_hints", "solution_shown", "gave_up"] as const;
export type SolveOutcome = (typeof SOLVE_OUTCOMES)[number];
export const SOLVE_OUTCOME_LABEL: Record<SolveOutcome, string> = {
  solved_alone: "Solved on your own",
  solved_with_hints: "Solved with hints",
  solution_shown: "Solution shown",
  gave_up: "Stopped",
};

/** Next hint level to offer: one above the highest used, capped at the full solution. */
export function nextHintLevel(highestUsed: number): HintLevel {
  return Math.min(4, Math.max(1, highestUsed + 1)) as HintLevel;
}

/**
 * Outcome of an attempt. `correct` is the student's own judgement after the check
 * (or the tutor's verdict they accepted); the full solution always counts as shown.
 */
export function solveOutcome(a: { highestHint: number; correct: boolean }): SolveOutcome {
  if (a.highestHint >= 4) return "solution_shown";
  if (!a.correct) return "gave_up";
  return a.highestHint === 0 ? "solved_alone" : "solved_with_hints";
}

/**
 * Topic status suggested by an outcome. Only ever moves up (callers compare with the
 * current status), and only an unaided solve counts as "reviewing".
 */
export function statusAfterSolve(outcome: SolveOutcome): "learning" | "reviewing" | null {
  if (outcome === "solved_alone") return "reviewing";
  if (outcome === "solved_with_hints" || outcome === "solution_shown") return "learning";
  return null;
}

/** Whether to suggest a retest of the same idea later (anything short of an unaided solve). */
export const needsRetest = (outcome: SolveOutcome) => outcome !== "solved_alone";

/** The student message sent for a hint request (visible in the conversation). */
export function hintMessage(level: HintLevel, note = ""): string {
  const ask = level === 4 ? "Please show me the full solution." : `Hint ${level} of 3: ${HINT_LABEL[level].toLowerCase()}`;
  return note.trim() ? `${ask}\n\nWhere I am: ${note.trim()}` : ask;
}

/** The student message sent to have their working checked. */
export function checkMessage(working: string): string {
  return `Please check my working and answer. Point to the first wrong step if there is one; don't fix it for me.\n\n${working.trim()}`;
}

/** Opening message for a problem the student brought. */
export function problemMessage(problem: string, attempt: string): string {
  const a = attempt.trim();
  return `Here is the problem I'm solving:\n\n${problem.trim()}\n\n${a ? `My attempt so far:\n\n${a}` : "I haven't started yet. Don't solve it: wait until I ask for a hint."}`;
}
