/**
 * Guided Solve controls shown in a tutor conversation that belongs to a solve
 * attempt: the next hint (one level at a time), "Check my working", and finishing
 * with an honest verdict. Hints and checks are ordinary messages the student sees.
 */
import clsx from "clsx";
import { CheckCheck, Flag, Lightbulb } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { SolveAttempt } from "@shared/api";
import { HINT_LABEL, SOLVE_OUTCOME_LABEL, nextHintLevel, type HintLevel } from "@shared/solve";
import { Modal, errorMessage, useToast } from "./ui";
import { useFinishSolve } from "../lib/api";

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
  const [finishing, setFinishing] = useState(false);
  if (attempt.status === "finished")
    return (
      <div className="solve-panel done">
        <span>
          <Flag size={14} /> {attempt.outcome ? SOLVE_OUTCOME_LABEL[attempt.outcome] : "Finished"}
          {attempt.hints > 0 && ` · ${attempt.hints} hint${attempt.hints > 1 ? "s" : ""}`}
        </span>
        <Link to="/solve" className="btn ghost small">
          Guided solving
        </Link>
      </div>
    );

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
        <button type="button" className="btn ghost small" disabled={busy || !hasMessages} onClick={() => setFinishing(true)}>
          <Flag size={14} /> Finish
        </button>
      </div>
      {finishing && <FinishDialog attempt={attempt} onClose={() => setFinishing(false)} />}
    </div>
  );
}

function FinishDialog({ attempt, onClose }: { attempt: SolveAttempt; onClose: () => void }) {
  const finish = useFinishSolve();
  const toast = useToast();
  const [note, setNote] = useState("");
  const done = (correct: boolean) =>
    finish.mutate(
      { id: attempt.id, correct, note },
      {
        onSuccess: (a) => {
          toast(a.outcome ? SOLVE_OUTCOME_LABEL[a.outcome] : "Finished");
          onClose();
        },
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );
  return (
    <Modal
      open
      onClose={onClose}
      title="How did it go?"
      description={
        attempt.highestHint >= 4
          ? "You saw the full solution, so this is recorded as “Solution shown”. Retry a similar question later."
          : "Be honest: it decides whether this topic needs another go."
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => done(false)} disabled={finish.isPending}>
            I didn't get there
          </button>
          <button type="button" className="btn primary" onClick={() => done(true)} disabled={finish.isPending}>
            I got a correct answer
          </button>
        </>
      }
    >
      <label className="field">
        <span>What tripped you up? (optional, for your history)</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </label>
    </Modal>
  );
}
