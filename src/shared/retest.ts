/**
 * Targeted retests for the mistake notebook. A retest is a Guided Solve attempt on a
 * fresh question aimed at one mistake. Only a checked, independent (no hints) correct
 * answer is a pass; two passes on different days resolve the mistake. Abandoned or
 * unfinished retests have no effect at all.
 * Pure helpers shared by the server, the web app and tests.
 */
import { addDays, nextReviewDate } from "./domain";
import type { SolveOutcome } from "./solve";

/** Independent correct retests, on different days, that resolve a mistake. */
export const PASSES_TO_RESOLVE = 2;

export interface RetestState {
  reviewCount: number;
  streak: number;
  /** YYYY-MM-DD of the last pass, if any. */
  lastPassOn: string | null;
}

export type RetestResultKind = "pass" | "fail" | "assisted";
export interface RetestResult {
  reviewCount: number;
  streak: number;
  lastPassOn: string | null;
  /** YYYY-MM-DD */
  nextReviewOn: string;
  /** pass: correct on your own · fail: incorrect answer · assisted: correct, but with hints or after the solution. */
  lastResult: RetestResultKind;
  resolve: boolean;
  /** A second pass on the same day: kept, but not counted towards resolving. */
  sameDay: boolean;
  /** Only a wrong answer counts as another occurrence of the mistake. */
  countsAsOccurrence: boolean;
}

/** Only an independent correct answer shows the misconception is fixed. */
export const retestPassed = (outcome: SolveOutcome) => outcome === "correct_alone";

/**
 * Apply a finished (checked) retest. Evidence rules:
 * - a pass counts only once per day, and two counted passes resolve the mistake;
 * - an incorrect answer resets the streak and counts as another occurrence;
 * - a correct answer that needed hints or the solution resets the streak but is not a new occurrence.
 */
export function applyRetest(state: RetestState, outcome: SolveOutcome, today: string): RetestResult {
  if (outcome === "correct_alone") {
    if (state.lastPassOn === today && state.streak > 0)
      return {
        reviewCount: state.reviewCount,
        streak: state.streak,
        lastPassOn: today,
        nextReviewOn: nextReviewDate(today, Math.max(0, state.reviewCount)),
        lastResult: "pass",
        resolve: false,
        sameDay: true,
        countsAsOccurrence: false,
      };
    const reviewCount = state.reviewCount + 1;
    const streak = state.streak + 1;
    return {
      reviewCount,
      streak,
      lastPassOn: today,
      nextReviewOn: nextReviewDate(today, reviewCount),
      lastResult: "pass",
      resolve: streak >= PASSES_TO_RESOLVE,
      sameDay: false,
      countsAsOccurrence: false,
    };
  }
  return {
    reviewCount: 0,
    streak: 0,
    lastPassOn: state.lastPassOn,
    nextReviewOn: addDays(today, 1),
    lastResult: outcome === "incorrect" ? "fail" : "assisted",
    resolve: false,
    sameDay: false,
    countsAsOccurrence: outcome === "incorrect",
  };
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
  if (a.outcome === "correct_alone") return null;
  const what = a.problem.trim() ? a.problem.trim().split("\n")[0]!.slice(0, 120) : `an original question on ${a.subject || "this topic"}`;
  const how =
    a.outcome === "correct_with_hints" ? "Needed hints" : a.outcome === "correct_after_solution" ? "Needed the full solution" : "Incorrect answer";
  const summary = a.note.trim() ? a.note.trim().slice(0, 300) : `${how}: ${what}`.slice(0, 300);
  return { summary, detail: `From Guided Solve: ${how.toLowerCase()}. Problem: ${what}` };
}
