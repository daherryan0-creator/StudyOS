/**
 * Guided Solve controls in a tutor conversation that belongs to a solve attempt.
 * - In progress: the next hint (one level at a time), "Check my working", Submit answer, Discard.
 *   Leaving is fine: the attempt simply stays paused, with no effect.
 * - Submitted answers are checked by calculation on this Mac (not by the AI's opinion).
 *   Uncertain checks wait for the student's review; nothing is marked wrong on a guess.
 */
import clsx from "clsx";
import { CheckCheck, CircleHelp, Flag, Lightbulb, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { SolveAttempt, SolveFinish } from "@shared/api";
import { HINT_LABEL, SOLVE_OUTCOME_LABEL, nextHintLevel, type HintLevel } from "@shared/solve";
import { Markdown } from "./Markdown";
import { ConfirmDialog, Modal, errorMessage, useToast } from "./ui";
import { useAbandonSolve, useReviewSolve, useSubmitSolve } from "../lib/api";
import { formatDate } from "../lib/format";

const VERDICT_LABEL = { correct: "Correct", incorrect: "Incorrect", review: "Needs your review" } as const;
const partName = (p: string) => (p ? `Part (${p})` : "Answer");

/** Toast text for a checked/reviewed attempt, including retest consequences. */
function resultMessage(a: SolveFinish): string {
  if (a.status === "review") return "Flagged for your review: the check couldn't confirm it either way.";
  const label = a.outcome ? SOLVE_OUTCOME_LABEL[a.outcome] : "Checked";
  if (a.retest) {
    const next = formatDate(a.retest.nextReviewOn, { day: "numeric", month: "short" });
    if (a.retest.resolved) return `${label}. Two independent passes on different days: mistake resolved.`;
    if (a.retest.result === "pass")
      return a.retest.sameDay ? `${label}. A second pass needs to be on another day to count.` : `${label}. Retest passed; next one ${next}.`;
    if (a.retest.result === "assisted") return `${label}. Not a pass yet (you had help): it comes back tomorrow.`;
    return `${label}. It comes back tomorrow.`;
  }
  if (a.loggedMistakeId) return `${label}. Added to your mistake notebook for a retest.`;
  return label;
}

export function SolvePanel({
  attempt,
  busy,
  hasMessages,
  draft,
  onHint,
  onCheck,
}: {
  attempt: SolveAttempt;
  busy: boolean;
  hasMessages: boolean;
  draft: string;
  onHint: (level: HintLevel) => void;
  onCheck: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const abandon = useAbandonSolve();

  if (attempt.status === "abandoned")
    return (
      <div className="solve-panel done">
        <span>
          <Trash2 size={14} /> Discarded. It has no effect on your mistakes or progress.
        </span>
        <Link to="/solve" className="btn ghost small">
          Guided solving
        </Link>
      </div>
    );
  if (attempt.status === "review" || attempt.status === "finished") return <CheckedPanel attempt={attempt} />;

  const next = nextHintLevel(attempt.highestHint);
  return (
    <div className="solve-panel">
      <div className="solve-steps" aria-label="Hints used">
        {[1, 2, 3, 4].map((l) => (
          <span key={l} className={clsx("solve-step", attempt.highestHint >= l && "used")} title={HINT_LABEL[l as HintLevel]} />
        ))}
        <span className="faint">
          {attempt.highestHint === 0 ? "No hints yet" : attempt.highestHint >= 4 ? "Solution shown" : `Hint ${attempt.highestHint} of 3 used`}
        </span>
      </div>
      <div className="btn-row">
        <button
          type="button"
          className="btn small"
          disabled={busy || !hasMessages}
          onClick={() => onHint(next)}
          title={draft.trim() ? "Your text in the box is sent with the hint request, so the hint fits where you are" : undefined}
        >
          <Lightbulb size={14} /> {next === 4 ? "Show the full solution" : `Hint: ${HINT_LABEL[next].toLowerCase()}`}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={busy || !draft.trim()}
          onClick={onCheck}
          title={draft.trim() ? "Sends your working in the box to be checked" : "Type your working in the box first"}
        >
          <CheckCheck size={14} /> Check my working
        </button>
        <button
          type="button"
          className="btn primary small"
          disabled={busy || (!hasMessages && attempt.source !== "own")}
          onClick={() => setSubmitting(true)}
        >
          <Send size={14} /> Submit answer
        </button>
        <button type="button" className="btn ghost icon small" aria-label="Discard attempt" title="Discard (no effect)" onClick={() => setDiscarding(true)}>
          <Trash2 size={14} />
        </button>
      </div>
      <p className="solve-note faint">You can leave at any time: an unfinished attempt just waits here and never counts against you.</p>
      {submitting && <SubmitDialog attempt={attempt} onClose={() => setSubmitting(false)} />}
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title="Discard this attempt?"
        body="It stays in your history as discarded and has no effect on your mistakes or progress. The conversation is kept."
        confirmLabel="Discard"
        onConfirm={() => abandon.mutate(attempt.id, { onSuccess: () => setDiscarding(false) })}
      />
    </div>
  );
}

function SubmitDialog({ attempt, onClose }: { attempt: SolveAttempt; onClose: () => void }) {
  const submit = useSubmitSolve();
  const toast = useToast();
  const [parts, setParts] = useState<string[]>(attempt.expectedParts.length ? attempt.expectedParts : [""]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [useKey, setUseKey] = useState(false);
  const [key, setKey] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const filled = parts.some((p) => answers[p]?.trim());
  const noRef = attempt.expectedParts.length === 0;

  return (
    <Modal
      open
      onClose={onClose}
      title="Submit your final answer"
      description="Checked by calculation on this Mac: equivalent forms, units and rounding are accepted. If the check can't be sure, it's flagged for your review, never marked wrong."
      onSubmit={() =>
        filled &&
        submit.mutate(
          { id: attempt.id, answers, answerKey: useKey ? key : {}, note },
          {
            onSuccess: (r) => {
              toast(resultMessage(r), r.verdict === "incorrect" ? "error" : undefined);
              onClose();
            },
            onError: (e) => toast(errorMessage(e), "error"),
          },
        )
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!filled || submit.isPending}>
            Check my answer
          </button>
        </>
      }
    >
      {parts.map((p, i) => (
        <div key={i} className="field-row">
          {!attempt.expectedParts.length && parts.length > 1 && (
            <input
              className="input part-label"
              value={p}
              aria-label="Part label"
              placeholder="a"
              onChange={(e) => {
                const v = e.target.value.trim().slice(0, 12);
                setParts(parts.map((x, j) => (j === i ? v : x)));
                setAnswers(({ [p]: old, ...rest }) => ({ ...rest, [v]: old ?? "" }));
              }}
            />
          )}
          <label className="field grow">
            <span>{partName(p)}</span>
            <input
              className="input mono"
              value={answers[p] ?? ""}
              onChange={(e) => setAnswers({ ...answers, [p]: e.target.value })}
              placeholder="e.g. 7.69 km/s · 3x^2 cos(x^3) · x = 2, -3"
              autoFocus={i === 0}
            />
          </label>
          {useKey && (
            <label className="field grow">
              <span>Answer key</span>
              <input className="input mono" value={key[p] ?? ""} onChange={(e) => setKey({ ...key, [p]: e.target.value })} placeholder="from the book / mark scheme" />
            </label>
          )}
        </div>
      ))}
      {!attempt.expectedParts.length && (
        <button type="button" className="btn ghost small" onClick={() => setParts([...parts.map((x, j) => x || String.fromCharCode(97 + j)), String.fromCharCode(97 + parts.length)])}>
          <Plus size={13} /> Another part
        </button>
      )}
      <label className="check-row">
        <input type="checkbox" checked={useKey} onChange={(e) => setUseKey(e.target.checked)} />
        <span>I have the answer from the book or mark scheme (trusted over the tutor's answer)</span>
      </label>
      {noRef && !useKey && (
        <p className="faint" style={{ fontSize: 13 }}>
          The tutor hasn't recorded a reference answer for this problem, so without an answer key it will be flagged for your review.
        </p>
      )}
      <label className="field">
        <span>Anything that tripped you up? (optional)</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </label>
    </Modal>
  );
}

function CheckedPanel({ attempt }: { attempt: SolveAttempt }) {
  const review = useReviewSolve();
  const toast = useToast();
  const decide = (correct: boolean) =>
    review.mutate(
      { id: attempt.id, correct },
      { onSuccess: (r) => toast(resultMessage(r)), onError: (e) => toast(errorMessage(e), "error") },
    );
  return (
    <div className={clsx("solve-result", attempt.status === "review" ? "review" : attempt.verdict)}>
      <div className="solve-result-head">
        {attempt.status === "review" ? <CircleHelp size={15} /> : <Flag size={15} />}
        <strong>
          {attempt.status === "review" ? "Needs your review" : attempt.outcome ? SOLVE_OUTCOME_LABEL[attempt.outcome] : "Checked"}
        </strong>
        {attempt.evidence && (
          <span className="faint">{attempt.evidence === "verified" ? " · checked by calculation" : " · decided by you after review"}</span>
        )}
      </div>
      <ul className="solve-checks">
        {attempt.verification.map((c) => {
          const ref = attempt.references.find((r) => r.part === c.part);
          return (
            <li key={c.part || "_"}>
              <span className={clsx("tag", c.verdict === "correct" ? "good" : c.verdict === "incorrect" ? "warn" : "")}>
                {partName(c.part)}: {VERDICT_LABEL[c.verdict]}
              </span>
              <span className="mono"> {attempt.answers[c.part] ?? ""}</span>
              {ref && (
                <span className="faint">
                  {" "}
                  · reference ({ref.source === "student" ? "your answer key" : ref.checked ? "tutor, checked" : "tutor, unchecked"}):{" "}
                  <span className="mono">{ref.value}</span>
                </span>
              )}
              <div className="faint solve-reasons">
                <Markdown source={c.reasons.join(" ")} />
              </div>
            </li>
          );
        })}
      </ul>
      {attempt.status === "review" ? (
        <>
          {attempt.verification.some((c) => c.verdict === "correct") && attempt.verification.some((c) => c.verdict !== "correct") && (
            <p style={{ fontSize: 13, margin: "4px 0" }}>
              <strong>Partly correct.</strong> StudyOS doesn't award partial marks: decide whether this counts as solved.
            </p>
          )}
          <p className="faint" style={{ fontSize: 13 }}>
            Compare with the working or the mark scheme (ask the tutor if you're unsure), then decide. Nothing counts until you do.
          </p>
          <div className="btn-row">
            <button className="btn small" disabled={review.isPending} onClick={() => decide(false)}>
              My answer is wrong
            </button>
            <button className="btn primary small" disabled={review.isPending} onClick={() => decide(true)}>
              My answer is right
            </button>
          </div>
        </>
      ) : (
        <Link to="/solve" className="btn ghost small">
          Guided solving
        </Link>
      )}
    </div>
  );
}
