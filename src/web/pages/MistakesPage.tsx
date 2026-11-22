import { Check, Plus, RotateCcw, Target, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { CURRICULA, CURRICULUM_LABEL } from "@shared/domain";
import { ErrorState, Loading, Modal, errorMessage, useToast } from "../components/ui";
import { useCourses, useCreateMistake, useDeleteMistake, useMistakes, useStartRetest, useUpdateMistake } from "../lib/api";
import type { Mistake } from "@shared/api";
import { PASSES_TO_RESOLVE } from "@shared/retest";
import { formatDate, relativeTime } from "../lib/format";

export function MistakesPage() {
  const [courseId, setCourseId] = useState(0);
  const [status, setStatus] = useState<"open" | "resolved" | "all">("open");
  const { data, isLoading, error, refetch } = useMistakes({ courseId: courseId || undefined, status });
  const { data: courses } = useCourses();
  const update = useUpdateMistake();
  const del = useDeleteMistake();
  const navigate = useNavigate();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const due = data?.filter((m) => m.due) ?? [];
  const retest = useStartRetest();
  const startRetest = (m: Mistake) =>
    retest.mutate(m.id, {
      onSuccess: (r) =>
        navigate(`/tutor/${r.conversationId}${m.activeRetest ? "" : `?draft=${encodeURIComponent(r.draft)}`}`),
      onError: (e) => toast(errorMessage(e), "error"),
    });

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Mistake notebook</span>
          <h1>{due.length ? `${due.length} due for review` : "Recurring misunderstandings"}</h1>
          <p className="lede">
            Mistakes come from the tutor, from guided solves you couldn't do independently, or from you. Retest one to get a
            fresh question aimed at it. A pass means your answer is checked correct with no hints; {PASSES_TO_RESOLVE} passes on
            different days resolve it. Reading an explanation or leaving a retest unfinished never counts either way.
          </p>
        </div>
        <div className="btn-row">
          <button className="btn" onClick={() => setAdding(true)}>
            <Plus size={15} /> Add mistake
          </button>
          {due.length > 0 && (
            <button className="btn primary" onClick={() => startRetest(due[0]!)} disabled={retest.isPending}>
              <Target size={15} /> Retest next due
            </button>
          )}
        </div>
      </header>

      <div className="btn-row" style={{ marginBottom: 18 }}>
        <div className="segmented" role="group" aria-label="Status">
          {(["open", "resolved", "all"] as const).map((s) => (
            <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {s === "open" ? "Open" : s === "resolved" ? "Resolved" : "All"}
            </button>
          ))}
        </div>
        <select className="select" style={{ width: "auto" }} value={courseId} onChange={(e) => setCourseId(Number(e.target.value))} aria-label="Course">
          <option value={0}>All courses</option>
          {CURRICULA.map((cur) => (
            <optgroup key={cur} label={CURRICULUM_LABEL[cur]}>
              {courses
                ?.filter((c) => c.curriculum === cur)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.code ? ` ${c.code}` : ""}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </div>

      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} retry={refetch} />
      ) : !data?.length ? (
        <div className="empty">
          <strong>{status === "open" ? "No open mistakes." : "Nothing here."}</strong>
          <span>Guided solves you don't finish on your own, and misconceptions the tutor spots in your work, appear here.</span>
        </div>
      ) : (
        <div className="list">
          {data.map((m) => (
            <div key={m.id} className="list-item mistake-row" data-color={m.course.color}>
              <span className="course-dot" />
              <div className="grow">
                <div className="title" style={{ whiteSpace: "normal" }}>
                  {m.summary}
                </div>
                <div className="sub" style={{ whiteSpace: "normal" }}>
                  {CURRICULUM_LABEL[m.course.curriculum]} {m.course.name}
                  {m.course.code && ` ${m.course.code}`}
                  {m.topic && (
                    <>
                      {" · "}
                      <Link to={`/topics/${m.topic.id}`}>{m.topic.title}</Link>
                    </>
                  )}
                  {m.occurrences > 1 && ` · seen ${m.occurrences}×`}
                  {` · ${m.origin === "tutor" ? "spotted by tutor" : m.origin === "solve" ? "from a guided solve" : "added by you"} ${relativeTime(m.createdAt)}`}
                  {m.status === "open" && m.streak > 0 && ` · passed ${m.streak} of ${PASSES_TO_RESOLVE}${m.lastPassOn ? ` (last ${formatDate(m.lastPassOn, { day: "numeric", month: "short" })})` : ""}`}
                  {m.status === "open" && m.lastResult === "fail" && " · last retest: incorrect"}
                  {m.status === "open" && m.lastResult === "assisted" && " · last retest: correct with help (not a pass)"}
                  {m.status === "open" && m.nextReviewOn && !m.due && ` · next review ${formatDate(m.nextReviewOn, { day: "numeric", month: "short" })}`}
                </div>
              </div>
              {m.due && <span className="tag warn">Due</span>}
              {m.status === "resolved" && <span className="tag">Resolved</span>}
              <div className="btn-row" style={{ gap: 2 }}>
                {m.status === "open" ? (
                  <>
                    <button
                      className="btn ghost small"
                      title="A fresh question aimed at this mistake. Solve it with no hints to pass."
                      onClick={() => startRetest(m)}
                      disabled={retest.isPending}
                    >
                      <Target size={13} /> {m.activeRetest ? "Continue retest" : "Retest"}
                    </button>
                    <button
                      className="btn ghost small"
                      title="Mark a review done without a retest: schedule the next review later"
                      onClick={() => update.mutate({ id: m.id, reviewed: true }, { onSuccess: () => toast("Review logged, next one scheduled") })}
                    >
                      <Check size={13} /> Reviewed
                    </button>
                    <button className="btn ghost small" onClick={() => update.mutate({ id: m.id, status: "resolved" })}>
                      Resolve
                    </button>
                  </>
                ) : (
                  <button className="btn ghost small" onClick={() => update.mutate({ id: m.id, status: "open" })}>
                    <RotateCcw size={13} /> Reopen
                  </button>
                )}
                <button
                  className="btn ghost icon small"
                  aria-label="Delete"
                  onClick={() => window.confirm("Delete this mistake?") && del.mutate(m.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <AddMistake open={adding} onClose={() => setAdding(false)} defaultCourseId={courseId || courses?.[0]?.id || 0} />
    </div>
  );
}

function AddMistake({ open, onClose, defaultCourseId }: { open: boolean; onClose: () => void; defaultCourseId: number }) {
  const { data: courses } = useCourses();
  const create = useCreateMistake();
  const toast = useToast();
  const [courseId, setCourseId] = useState(defaultCourseId);
  const [summary, setSummary] = useState("");
  const [detail, setDetail] = useState("");
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a mistake"
      onSubmit={() =>
        summary.trim() &&
        create.mutate(
          { courseId: courseId || defaultCourseId, summary: summary.trim(), detail },
          {
            onSuccess: () => {
              setSummary("");
              setDetail("");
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
          <button type="submit" className="btn primary" disabled={!summary.trim()}>
            Add
          </button>
        </>
      }
    >
      <label className="field">
        <span>Course</span>
        <select className="select" value={courseId || defaultCourseId} onChange={(e) => setCourseId(Number(e.target.value))}>
          {courses?.map((c) => (
            <option key={c.id} value={c.id}>
              {CURRICULUM_LABEL[c.curriculum]} · {c.name}
              {c.code ? ` ${c.code}` : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>The misunderstanding</span>
        <input className="input" autoFocus value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="e.g. I mix up the conditions for SHM" />
      </label>
      <label className="field">
        <span>Details (optional)</span>
        <textarea className="textarea" rows={4} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </label>
    </Modal>
  );
}
