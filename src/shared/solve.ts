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

export const SOLVE_STATUSES = ["active", "review", "finished", "abandoned"] as const;
export type SolveStatus = (typeof SOLVE_STATUSES)[number];

/**
 * Outcomes exist only for attempts with a submitted, checked answer. Leaving, pausing
 * or closing the app leaves an attempt "active" (shown as paused); discarding it makes
 * it "abandoned". Neither has an outcome or any effect on mistakes or mastery.
 */
export const SOLVE_OUTCOMES = ["correct_alone", "correct_with_hints", "correct_after_solution", "incorrect"] as const;
export type SolveOutcome = (typeof SOLVE_OUTCOMES)[number];
export const SOLVE_OUTCOME_LABEL: Record<SolveOutcome, string> = {
  correct_alone: "Correct on your own",
  correct_with_hints: "Correct with hints",
  correct_after_solution: "Correct after seeing the solution",
  incorrect: "Incorrect",
};

/** An active attempt untouched for this long is shown as paused (it never expires or counts against you). */
export const PAUSED_AFTER_MS = 2 * 60 * 60 * 1000;

/** Next hint level to offer: one above the highest used, capped at the full solution. */
export function nextHintLevel(highestUsed: number): HintLevel {
  return Math.min(4, Math.max(1, highestUsed + 1)) as HintLevel;
}

/** Outcome of a checked answer: correctness from verification/review, independence from hints used. */
export function solveOutcome(a: { highestHint: number; correct: boolean }): SolveOutcome {
  if (!a.correct) return "incorrect";
  if (a.highestHint >= 4) return "correct_after_solution";
  return a.highestHint === 0 ? "correct_alone" : "correct_with_hints";
}

/**
 * Topic status suggested by an outcome (callers only ever move status up).
 * Only independent correct work is evidence of more than "learning"; "confident" needs
 * independent correct solves on two different days (decided by the caller).
 */
export function statusAfterSolve(outcome: SolveOutcome): "learning" | "reviewing" {
  return outcome === "correct_alone" ? "reviewing" : "learning";
}

/** Whether to retest the idea later (anything short of an independent correct solve). */
export const needsRetest = (outcome: SolveOutcome) => outcome !== "correct_alone";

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
