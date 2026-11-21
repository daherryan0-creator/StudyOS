import { Check, MessageSquareText, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { CURRICULA, CURRICULUM_LABEL } from "@shared/domain";
import { ErrorState, Loading, Modal, errorMessage, useToast } from "../components/ui";
import { useCourses, useCreateMistake, useDeleteMistake, useMistakes, useUpdateMistake } from "../lib/api";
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

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Mistake notebook</span>
          <h1>{due.length ? `${due.length} due for review` : "Recurring misunderstandings"}</h1>
          <p className="lede">
            The tutor adds a mistake when your own work shows a specific misconception; you can add your own too.
            Each one comes back after 1, 3, 7, 14 and 30 days until you mark it resolved.
          </p>
        </div>
        <button className="btn primary" onClick={() => setAdding(true)}>
          <Plus size={15} /> Add mistake
        </button>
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
          <span>Use Guided Solve or Exam Practice in the tutor; misconceptions it spots in your work will appear here.</span>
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
                  {` · ${m.origin === "tutor" ? "spotted by tutor" : "added by you"} ${relativeTime(m.createdAt)}`}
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
                      title="Start a Review My Mistakes session for this course"
                      onClick={() => navigate(`/tutor/new?courseId=${m.course.id}&mode=review${m.topic ? `&topicId=${m.topic.id}` : ""}`)}
                    >
                      <MessageSquareText size={13} /> Practise
                    </button>
                    <button
                      className="btn ghost small"
                      title="I reviewed it and got it right: schedule the next review later"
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
