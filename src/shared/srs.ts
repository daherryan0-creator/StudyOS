/**
 * Flashcard spaced repetition (an SM-2 variant with four answer buttons).
 * Pure functions shared by the server, the web app and tests.
 *
 * - Again: the card comes back later in the same session (due today), ease drops.
 * - Hard / Good / Easy: the interval grows by a factor tied to the card's ease.
 * - If an exam for the card's course is coming up, intervals are capped so the
 *   card is seen at least once more before the exam.
 */
import { addDays } from "./domain";

export const SRS_RATINGS = [1, 2, 3, 4] as const;
export type SrsRating = (typeof SRS_RATINGS)[number];
export const SRS_RATING_LABEL: Record<SrsRating, string> = { 1: "Again", 2: "Hard", 3: "Good", 4: "Easy" };

export interface SrsState {
  intervalDays: number;
  ease: number;
  reps: number;
  lapses: number;
}

export interface SrsResult extends SrsState {
  /** YYYY-MM-DD */
  due: string;
}

export const NEW_CARD: SrsState = { intervalDays: 0, ease: 2.5, reps: 0, lapses: 0 };
const MIN_EASE = 1.3;
const MAX_EASE = 3.2;
const MAX_INTERVAL = 365;
const clampEase = (e: number) => Math.round(Math.min(MAX_EASE, Math.max(MIN_EASE, e)) * 100) / 100;

/**
 * Next state after a review on `today`.
 * `daysToExam` (optional): days until the next exam for this course; when it is 2 or
 * more, the interval is capped so the card is due again before exam day.
 */
export function review(state: SrsState, rating: SrsRating, today: string, daysToExam?: number | null): SrsResult {
  let { intervalDays, ease, reps, lapses } = state;
  if (rating === 1) {
    if (reps > 0) lapses += 1;
    reps = 0;
    intervalDays = 0;
    ease = clampEase(ease - 0.2);
  } else {
    const prev = Math.max(intervalDays, 0);
    // Good first; Hard is shorter and Easy longer, so the buttons always differ.
    const good = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(prev + 1, Math.round(prev * ease));
    let next: number;
    if (rating === 3) next = good;
    else if (rating === 2) next = reps === 0 ? 1 : Math.min(good, Math.max(prev + 1, Math.round(prev * 1.2)));
    else next = Math.max(good + 1, reps === 0 ? 3 : Math.round(prev * ease * 1.3));
    if (rating === 2) ease = clampEase(ease - 0.15);
    if (rating === 4) ease = clampEase(ease + 0.15);
    reps += 1;
    intervalDays = Math.min(MAX_INTERVAL, next);
    if (daysToExam != null && daysToExam >= 2) intervalDays = Math.min(intervalDays, daysToExam - 1);
  }
  return { intervalDays, ease, reps, lapses, due: addDays(today, intervalDays) };
}

/** Short label for the interval each button would give, e.g. "now", "1d", "3w". */
export function intervalLabel(days: number): string {
  if (days <= 0) return "now";
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.round(days / 7)}w`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return "1y";
}

/** Interval preview for all four buttons. */
export function previewIntervals(state: SrsState, today: string, daysToExam?: number | null): Record<SrsRating, number> {
  const out = {} as Record<SrsRating, number>;
  for (const r of SRS_RATINGS) out[r] = review(state, r, today, daysToExam).intervalDays;
  return out;
}

/**
 * Suggest flashcards from revision notes without any AI: bold-term definitions
 * ("**Term**: meaning", "**Term** — meaning") and "Q: … / A: …" line pairs.
 * Returns front/back pairs (Markdown kept, citation marks dropped); duplicates removed.
 */
export function cardsFromNotes(markdown: string): { front: string; back: string }[] {
  const out: { front: string; back: string }[] = [];
  const seen = new Set<string>();
  const push = (front: string, back: string) => {
    const f = front.trim().replace(/[:\s—–-]+$/, "");
    const b = back.replace(/\s*\[S\d+\]/g, "").trim();
    const key = f.toLowerCase();
    if (f.length < 2 || b.length < 3 || seen.has(key)) return;
    seen.add(key);
    out.push({ front: f, back: b });
  };
  const strip = (l: string) => l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = strip(lines[i]!);
    const qa = /^(?:\*\*)?Q(?:uestion)?\s*\d*[:.](?:\*\*)?\s*(.+)$/i.exec(line);
    if (qa) {
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++; // allow a blank line between Q and A
      const a = /^(?:\*\*)?A(?:nswer)?\s*\d*[:.](?:\*\*)?\s*(.+)$/i.exec(strip(lines[j] ?? ""));
      if (a) {
        push(qa[1]!, a[1]!);
        i = j;
      }
      continue;
    }
    const def = /^\*\*(.+?):\*\*\s*(.+)$/.exec(line) ?? /^\*\*(.+?)\*\*\s*(?::|—|–|-|=)\s*(.+)$/.exec(line);
    if (def) push(def[1]!, def[2]!);
  }
  return out;
}
