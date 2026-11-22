/**
 * Targeted retests for the mistake notebook. A retest is a Guided Solve attempt on a
 * fresh question aimed at one mistake. Solving it unaided is a pass: the mistake moves
 * up the review ladder, and two passes in a row resolve it. Anything less resets it.
 * Pure helpers shared by the server, the web app and tests.
 */
import { addDays, nextReviewDate } from "./domain";
import type { SolveOutcome } from "./solve";

/** Consecutive unaided passes that resolve a mistake. */
export const PASSES_TO_RESOLVE = 2;

export interface RetestState {
  reviewCount: number;
  streak: number;
}

export interface RetestResult extends RetestState {
  /** YYYY-MM-DD */
  nextReviewOn: string;
  lastResult: "pass" | "fail";
  resolve: boolean;
}

/** Only an unaided solve shows the misconception is fixed. */
export const retestPassed = (outcome: SolveOutcome) => outcome === "solved_alone";

export function applyRetest(state: RetestState, passed: boolean, today: string): RetestResult {
  if (!passed)
    return { reviewCount: 0, streak: 0, nextReviewOn: addDays(today, 1), lastResult: "fail", resolve: false };
  const reviewCount = state.reviewCount + 1;
  const streak = state.streak + 1;
  return { reviewCount, streak, nextReviewOn: nextReviewDate(today, reviewCount), lastResult: "pass", resolve: streak >= PASSES_TO_RESOLVE };
}

/** First message of a retest (not sent until the student presses Send). */
export function retestDraft(summary: string, subject: string): string {
  return `Retest my mistake${subject ? ` in ${subject}` : ""}: "${summary.trim()}"\n\nSet me ONE original exam-style question that would expose this mistake if I still make it. Don't mention the mistake in the question. Then wait for my attempt: no hints until I ask.`;
}

/**
 * Notebook entry for a guided solve the student didn't finish unaided, or null when
 * it needs none. Uses the student's own note when they gave one.
 */
export function mistakeFromSolve(a: {
  outcome: SolveOutcome;
  note: string;
  problem: string;
  subject: string;
}): { summary: string; detail: string } | null {
  if (a.outcome === "solved_alone") return null;
  const what = a.problem.trim() ? a.problem.trim().split("\n")[0]!.slice(0, 120) : `an original question on ${a.subject || "this topic"}`;
  const how = a.outcome === "solved_with_hints" ? "needed hints" : a.outcome === "solution_shown" ? "needed the full solution" : "didn't finish";
  const summary = a.note.trim() ? a.note.trim().slice(0, 300) : `Couldn't solve unaided (${how}): ${what}`.slice(0, 300);
  return { summary, detail: `From Guided Solve: ${how}. Problem: ${what}` };
}
