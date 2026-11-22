/**
 * Exam Tomorrow: plan revision for one exam (course, exam, covered chapters,
 * hours, weak spots, goals), then work through it block by block. Each block
 * opens a focused tutor conversation; finishing a block with a confidence rating
 * adapts the rest of the plan. Understanding first, then independent practice.
 */
import clsx from "clsx";
import { AlarmClock, Check, Coffee, MessageSquareText, Plus, SkipForward, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { RevisionBlock, RevisionPlan } from "@shared/api";
import { CURRICULUM_LABEL, addDays, todayISO } from "@shared/domain";
import { CONFIDENCE_LABEL, REVISION_PHASE_LABEL, breakAfter } from "@shared/revision";
import { ConfirmDialog, ErrorState, Loading, Modal, Spinner, StatusGlyph, errorMessage, useToast } from "../components/ui";
import {
  useCompleteBlock,
  useCourse,
  useCourses,
  useCreateChapter,
  useCreateRevisionPlan,
  useDeleteRevisionPlan,
  useRevisionPlan,
  useRevisionPlans,
  useSetTimeLeft,
  useSkipBlock,
  useStartBlock,
} from "../lib/api";

const when = (days: number) =>
  days < 0 ? "Exam has passed" : days === 0 ? "Exam today" : days === 1 ? "Exam tomorrow" : `Exam in ${days} days`;
const hm = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);

// ---------------------------------------------------------------------- list

export function RevisionListPage() {
  const { data, isLoading, error, refetch } = useRevisionPlans();
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState error={error} retry={refetch} />;
  const ordered = [...data.filter((p) => p.status === "active"), ...data.filter((p) => p.status === "finished")];
  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Exam Tomorrow</span>
          <h1>Revise for an exam</h1>
          <p className="lede">
            Tell StudyOS what's on the exam and how much time you have. You get a schedule that teaches each topic before you
            practise it, then adapts after every block.
          </p>
        </div>
        <Link to="/revise/new" className="btn primary">
          <Plus size={15} /> Plan an exam
        </Link>
      </header>
      {ordered.length === 0 ? (
        <div className="empty">
          <strong>No revision plans yet.</strong>
          <span>Start with the exam that's coming up soonest.</span>
        </div>
      ) : (
        <div className="list">
          {ordered.map((p) => (
            <Link key={p.id} to={`/revise/${p.id}`} className="list-item" data-color={p.course.color}>
              <span className="doc-icon">
                <AlarmClock size={16} />
              </span>
              <div className="grow">
                <div className="title">{p.title}</div>
                <div className="sub">
                  {CURRICULUM_LABEL[p.course.curriculum]} {p.course.name}
                  {p.course.code && ` ${p.course.code}`} · {p.status === "finished" ? "Finished" : when(p.daysToExam)} · {p.examDate}
                </div>
              </div>
              <span className="tag">
                {p.blocksDone}/{p.blocksTotal} blocks
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------- new

export function RevisionNewPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { data: courses } = useCourses();
  const [courseId, setCourseId] = useState(Number(params.get("courseId")) || 0);
  const { data: course } = useCourse(courseId);
  const create = useCreateRevisionPlan();
  const addChapter = useCreateChapter();

  const today = todayISO();
  const [examChoice, setExamChoice] = useState<number | "new">("new");
  const [examTitle, setExamTitle] = useState("");
  const [examDate, setExamDate] = useState(addDays(today, 1));
  const [paperId, setPaperId] = useState<number | null>(null);
  const [chapterIds, setChapterIds] = useState<number[]>([]);
  const [showInactive, setShowInactive] = useState(false);
  const [newChapter, setNewChapter] = useState("");
  const [hours, setHours] = useState(3);
  const [weakTopicIds, setWeakTopicIds] = useState<number[]>([]);
  const [weakText, setWeakText] = useState("");
  const [goals, setGoals] = useState("");

  useEffect(() => {
    setChapterIds([]);
    setWeakTopicIds([]);
    setPaperId(null);
    setExamChoice("new");
    setExamTitle("");
  }, [courseId]);
  useEffect(() => {
    if (course && course.id === courseId && !examTitle) setExamTitle(`${course.name}${course.code ? ` ${course.code}` : ""} exam`);
  }, [course, courseId, examTitle]);

  const ready = course && course.id === courseId;
  const upcoming = ready ? course.exams.filter((e) => e.date >= today) : [];
  const activePapers = ready ? course.papers.filter((p) => p.status === "in_progress" || p.status === "not_started") : [];
  const allChapters = ready ? course.chapters : [];
  const chapters = allChapters.filter((ch) => showInactive || ch.active);
  const hidden = allChapters.length - chapters.length;
  const weakCandidates = allChapters
    .filter((ch) => chapterIds.includes(ch.id))
    .flatMap((ch) => ch.topics.map((t) => ({ ...t, chapter: ch.title })));
  const weakNotes = weakText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const nothingChosen = chapterIds.length + weakTopicIds.length + weakNotes.length === 0;

  const submit = () =>
    create.mutate(
      {
        courseId,
        ...(examChoice === "new" ? { newExam: { title: examTitle.trim(), date: examDate, paperId } } : { examId: examChoice }),
        chapterIds,
        weakTopicIds,
        weakNotes,
        hours,
        goals,
      },
      { onSuccess: (p) => navigate(`/revise/${p.id}`), onError: (e) => toast(errorMessage(e), "error") },
    );

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Exam Tomorrow</span>
          <h1>Plan an exam</h1>
        </div>
      </header>

      <form
        className="panel panel-pad revise-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field">
          <span>1. Course</span>
          <select className="select" value={courseId} onChange={(e) => setCourseId(Number(e.target.value))} required>
            <option value={0} disabled>
              Choose a course
            </option>
            {(courses ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {CURRICULUM_LABEL[c.curriculum]} {c.name}
                {c.code && ` ${c.code}`}
              </option>
            ))}
          </select>
        </label>

        {ready && (
          <>
            <div className="field">
              <span>2. Exam</span>
              {upcoming.length > 0 && (
                <select
                  className="select"
                  value={examChoice}
                  onChange={(e) => setExamChoice(e.target.value === "new" ? "new" : Number(e.target.value))}
                  aria-label="Exam"
                >
                  {upcoming.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title} · {e.date}
                    </option>
                  ))}
                  <option value="new">Add a new exam…</option>
                </select>
              )}
              {examChoice === "new" && (
                <div className="form-grid" style={{ marginTop: 8 }}>
                  <label className="field">
                    <span>Exam name</span>
                    <input className="input" value={examTitle} onChange={(e) => setExamTitle(e.target.value)} required />
                  </label>
                  <label className="field">
                    <span>Date</span>
                    <input
                      className="input"
                      type="date"
                      value={examDate}
                      min={today}
                      onChange={(e) => setExamDate(e.target.value)}
                      required
                    />
                  </label>
                  {course.curriculum === "cambridge" && activePapers.length > 0 && (
                    <label className="field">
                      <span>Paper</span>
                      <select className="select" value={paperId ?? 0} onChange={(e) => setPaperId(Number(e.target.value) || null)}>
                        <option value={0}>Not paper-specific</option>
                        {activePapers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>

            <div className="field">
              <span>3. Chapters on this exam</span>
              {chapters.length === 0 && (
                <small>
                  {course.curriculum === "sabis"
                    ? "This SABIS course has no chapters yet. Add the ones on your exam, named as your school names them (e.g. “Ch 8 Gravitation”)."
                    : "No chapters yet."}
                </small>
              )}
              <div className="check-grid">
                {chapters.map((ch) => (
                  <label key={ch.id} className={clsx("check-chip", chapterIds.includes(ch.id) && "on")}>
                    <input type="checkbox" checked={chapterIds.includes(ch.id)} onChange={() => setChapterIds(toggle(chapterIds, ch.id))} />
                    {ch.title}
                  </label>
                ))}
              </div>
              {hidden > 0 && (
                <button type="button" className="link-button" onClick={() => setShowInactive((v) => !v)}>
                  {showInactive ? "Hide" : "Show"} {hidden} chapter{hidden === 1 ? "" : "s"} from completed papers
                </button>
              )}
              <div className="btn-row" style={{ marginTop: 8 }}>
                <input
                  className="input"
                  placeholder="Add a chapter to this course"
                  value={newChapter}
                  onChange={(e) => setNewChapter(e.target.value)}
                  style={{ maxWidth: 320 }}
                  aria-label="New chapter title"
                />
                <button
                  type="button"
                  className="btn small"
                  disabled={!newChapter.trim() || addChapter.isPending}
                  onClick={() =>
                    addChapter.mutate(
                      { courseId, title: newChapter.trim() },
                      {
                        onSuccess: (ch) => {
                          setChapterIds((ids) => [...ids, ch.id]);
                          setNewChapter("");
                        },
                        onError: (e) => toast(errorMessage(e), "error"),
                      },
                    )
                  }
                >
                  <Plus size={13} /> Add
                </button>
              </div>
            </div>

            <label className="field" style={{ maxWidth: 260 }}>
              <span>4. Study time you have (hours)</span>
              <input
                className="input tnum"
                type="number"
                min={0.5}
                max={16}
                step={0.5}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              />
            </label>

            <div className="field">
              <span>5. Weak spots</span>
              {weakCandidates.length > 0 && (
                <div className="check-grid">
                  {weakCandidates.map((t) => (
                    <label key={t.id} className={clsx("check-chip", weakTopicIds.includes(t.id) && "on")} title={t.chapter}>
                      <input type="checkbox" checked={weakTopicIds.includes(t.id)} onChange={() => setWeakTopicIds(toggle(weakTopicIds, t.id))} />
                      <StatusGlyph status={t.status} size={13} /> {t.title}
                    </label>
                  ))}
                </div>
              )}
              <textarea
                className="textarea"
                rows={2}
                placeholder="Anything else you find hard, one per line (e.g. “banked curves”, “buffer pH”)"
                value={weakText}
                onChange={(e) => setWeakText(e.target.value)}
                aria-label="Other weak spots"
              />
            </div>

            <label className="field">
              <span>6. What do you want to get out of this session?</span>
              <textarea
                className="textarea"
                rows={2}
                placeholder="e.g. Understand why the methods work, get faster at multi-step questions"
                value={goals}
                onChange={(e) => setGoals(e.target.value)}
              />
            </label>

            <div className="btn-row" style={{ justifyContent: "flex-end" }}>
              {nothingChosen && <span className="faint">Choose at least one chapter or weak spot.</span>}
              <button
                className="btn primary"
                type="submit"
                disabled={create.isPending || nothingChosen || (examChoice === "new" && !examTitle.trim())}
              >
                {create.isPending ? <Spinner /> : <AlarmClock size={15} />} Build my plan
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------- plan

export function RevisionPlanPage() {
  const id = Number(useParams().id);
  const { data: plan, isLoading, error, refetch } = useRevisionPlan(id);
  if (isLoading) return <Loading />;
  if (error || !plan) return <ErrorState error={error} retry={refetch} />;
  return <PlanView plan={plan} />;
}

function PlanView({ plan }: { plan: RevisionPlan }) {
  const navigate = useNavigate();
  const toast = useToast();
  const start = useStartBlock();
  const skip = useSkipBlock();
  const setTime = useSetTimeLeft();
  const del = useDeleteRevisionPlan();
  const [rating, setRating] = useState<RevisionBlock | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const roundHalf = (m: number) => Math.round((m / 60) * 2) / 2;
  const [hoursLeft, setHoursLeft] = useState(roundHalf(plan.minutesLeft));
  useEffect(() => setHoursLeft(roundHalf(plan.minutesLeft)), [plan.minutesLeft]);

  const current = plan.blocks.find((b) => b.status === "todo");
  const breaks = useMemo(() => breakAfter(plan.blocks), [plan.blocks]);
  const pctDone = plan.blocksTotal ? Math.round((plan.blocksDone / plan.blocksTotal) * 100) : 0;

  const open = (b: RevisionBlock) =>
    start.mutate(b.id, {
      onSuccess: (s) =>
        navigate(`/tutor/${s.conversationId}?plan=${plan.id}${b.conversationId ? "" : `&draft=${encodeURIComponent(s.draft)}`}`),
      onError: (e) => toast(errorMessage(e), "error"),
    });

  return (
    <div className="page narrow" data-color={plan.course.color}>
      <header className="page-head">
        <div>
          <span className="eyebrow">
            Exam Tomorrow · {CURRICULUM_LABEL[plan.course.curriculum]} {plan.course.name}
            {plan.course.code && ` ${plan.course.code}`}
          </span>
          <h1>{plan.title}</h1>
          <p className="lede">
            {plan.status === "finished" ? "Plan finished" : when(plan.daysToExam)} · {plan.examDate} · {hm(plan.minutesDone)} of{" "}
            {hm(plan.minutesPlanned)} done
          </p>
        </div>
        <button className="btn ghost icon" aria-label="Delete plan" onClick={() => setConfirmDelete(true)}>
          <Trash2 size={15} />
        </button>
      </header>

      <div className="revise-progress" role="progressbar" aria-valuenow={pctDone} aria-valuemin={0} aria-valuemax={100} aria-label="Blocks done">
        <div style={{ width: `${pctDone}%` }} />
      </div>

      <section className="revise-meta">
        <div className="btn-row" style={{ flexWrap: "wrap", gap: 6 }}>
          {plan.chapters.map((c) => (
            <span key={c.id} className="tag">
              {c.title}
            </span>
          ))}
          {plan.weakTopics.map((t) => (
            <span key={t.id} className="tag warn">
              Weak: {t.title}
            </span>
          ))}
          {plan.weakNotes.map((n) => (
            <span key={n} className="tag warn">
              Weak: {n}
            </span>
          ))}
        </div>
        {plan.goals && <p className="faint">Goal: {plan.goals}</p>}
        {plan.status === "active" && (
          <form
            className="btn-row"
            onSubmit={(e) => {
              e.preventDefault();
              setTime.mutate(
                { id: plan.id, hoursLeft },
                { onSuccess: () => toast("Plan re-fitted to the time you have"), onError: (er) => toast(errorMessage(er), "error") },
              );
            }}
          >
            <span className="faint">I have</span>
            <input
              className="input tnum"
              type="number"
              min={0}
              max={16}
              step={0.5}
              value={hoursLeft}
              onChange={(e) => setHoursLeft(Number(e.target.value))}
              style={{ width: 80 }}
              aria-label="Hours left"
            />
            <span className="faint">hours left</span>
            <button className="btn small" type="submit" disabled={setTime.isPending}>
              Re-plan
            </button>
          </form>
        )}
      </section>

      {plan.status === "finished" && (
        <div className="empty" style={{ marginBottom: 16 }}>
          <strong>Plan finished. Good luck in the exam!</strong>
          <span>Your blocks were logged as study time and the topics you practised moved up. Sleep matters more than one more question.</span>
        </div>
      )}

      <ol className="revise-blocks">
        {plan.blocks.map((b, i) => (
          <li key={b.id} className={clsx("revise-block", b.status, b === current && "current", `phase-${b.phase}`)}>
            <div className="revise-block-main">
              <span className="phase-chip">{REVISION_PHASE_LABEL[b.phase]}</span>
              <div className="grow">
                <div className="title">
                  {b.label || "Everything covered"}
                  {b.guided && b.phase === "practice" && <span className="faint"> · hints first</span>}
                </div>
                <div className="sub">{b.reason}</div>
                {b.status === "done" && b.confidence && (
                  <div className="sub done-line">
                    <Check size={12} /> Done · {CONFIDENCE_LABEL[b.confidence]}
                    {b.note && ` · ${b.note}`}
                  </div>
                )}
              </div>
              <span className="tnum faint">{hm(b.minutes)}</span>
            </div>
            {b.status === "todo" && (
              <div className="btn-row revise-actions">
                <button className={clsx("btn small", b === current && "primary")} onClick={() => open(b)} disabled={start.isPending}>
                  <MessageSquareText size={13} /> {b.conversationId ? "Continue" : "Start"}
                </button>
                <button className="btn small" onClick={() => setRating(b)}>
                  <Check size={13} /> Done…
                </button>
                <button
                  className="btn ghost small"
                  onClick={() => skip.mutate(b.id, { onError: (e) => toast(errorMessage(e), "error") })}
                  disabled={skip.isPending}
                >
                  <SkipForward size={13} /> Skip
                </button>
              </div>
            )}
            {breaks.has(i) && b.status !== "skipped" && i < plan.blocks.length - 1 && (
              <div className="revise-break">
                <Coffee size={12} /> 5-minute break
              </div>
            )}
          </li>
        ))}
      </ol>

      <RateDialog block={rating} onClose={() => setRating(null)} />
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete the plan for “${plan.title}”?`}
        body="The schedule is removed. The exam, study time already logged, topic progress and tutor conversations stay."
        confirmLabel="Delete plan"
        onConfirm={() => del.mutate(plan.id, { onSuccess: () => navigate("/revise") })}
      />
    </div>
  );
}

function RateDialog({ block, onClose }: { block: RevisionBlock | null; onClose: () => void }) {
  const complete = useCompleteBlock();
  const toast = useToast();
  const [confidence, setConfidence] = useState(3);
  const [minutes, setMinutes] = useState(0);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (block) {
      setConfidence(3);
      setMinutes(block.minutes);
      setNote("");
    }
  }, [block]);
  if (!block) return null;
  const submit = () =>
    complete.mutate(
      { id: block.id, confidence, minutesSpent: minutes || undefined, note },
      {
        onSuccess: () => {
          toast(
            confidence <= 2
              ? "Added a short extra block for this, with hints first."
              : confidence === 5
                ? "Shortened the rest of this topic; the time goes to weaker material."
                : "Saved. On to the next block.",
          );
          onClose();
        },
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );
  return (
    <Modal
      open
      onClose={onClose}
      title="How did that go?"
      description={`${REVISION_PHASE_LABEL[block.phase]}: ${block.label || "everything covered"}`}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={complete.isPending}>
            Save and adapt
          </button>
        </>
      }
    >
      <div className="confidence-scale" role="radiogroup" aria-label="Confidence">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={confidence === n}
            className={clsx(confidence === n && "on")}
            onClick={() => setConfidence(n)}
          >
            <strong>{n}</strong>
            <span>{CONFIDENCE_LABEL[n]}</span>
          </button>
        ))}
      </div>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <label className="field">
          <span>Minutes spent</span>
          <input className="input tnum" type="number" min={1} max={600} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </label>
        <label className="field">
          <span>Note (optional)</span>
          <input className="input" value={note} placeholder="e.g. still mixing up the signs" onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}
