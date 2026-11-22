/**
 * Guided solving: start a problem (your own, or an original exam-style question the
 * tutor sets), work it in the tutor with hints one level at a time, and keep an honest
 * history of outcomes with a one-click retry on a fresh question.
 */
import clsx from "clsx";
import { Lightbulb, MessageSquareText, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { CURRICULUM_LABEL } from "@shared/domain";
import type { SolveAttempt } from "@shared/api";
import { PAUSED_AFTER_MS, SOLVE_OUTCOME_LABEL, needsRetest } from "@shared/solve";
import { ErrorState, Loading, Spinner, errorMessage, useToast } from "../components/ui";
import { useCourse, useCourses, useSolveAttempts, useStartSolve } from "../lib/api";
import { relativeTime } from "../lib/format";
import { CourseSelect } from "./NotesPage";

/** In progress, paused (left for a while: no effect), waiting for review, discarded, or the checked outcome. */
function statusLabel(a: SolveAttempt): string {
  if (a.status === "abandoned") return "Discarded";
  if (a.status === "review") return "Needs your review";
  if (a.status === "active") return Date.now() - Date.parse(a.updatedAt) > PAUSED_AFTER_MS ? "Paused" : "In progress";
  return a.outcome ? SOLVE_OUTCOME_LABEL[a.outcome] : "Finished";
}

type StartInput = Parameters<ReturnType<typeof useStartSolve>["mutate"]>[0];

export function SolvePage() {
  const { data: attempts, isLoading, error, refetch } = useSolveAttempts();
  const start = useStartSolve();
  const navigate = useNavigate();
  const toast = useToast();

  const open = (v: StartInput) =>
    start.mutate(v, {
      onSuccess: (s) => navigate(`/tutor/${s.conversationId}?draft=${encodeURIComponent(s.draft)}`),
      onError: (e) => toast(errorMessage(e), "error"),
    });

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Guided solving</span>
          <h1>Solve it yourself, with hints when you need them</h1>
          <p className="lede">
            Try first. Ask for one hint at a time (which idea applies, setting it up, the next step), get your working checked,
            and see the full solution only if you ask. Your final answer is checked by calculation, not by the AI's opinion.
            Leaving or discarding an attempt never counts against you.
          </p>
        </div>
      </header>

      <StartForm busy={start.isPending} onStart={open} />

      <section className="section">
        <div className="section-head">
          <h2>Your attempts</h2>
        </div>
        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorState error={error} retry={refetch} />
        ) : !attempts?.length ? (
          <p className="faint">Nothing yet. Your first attempt will appear here.</p>
        ) : (
          <div className="list">
            {attempts.map((a) => (
              <div key={a.id} className="list-item" data-color={a.course.color}>
                <span className="course-dot" />
                <div className="grow">
                  <div className="title">
                    {a.source === "own" ? a.problem.split("\n")[0] : `Original question · ${a.topic?.title ?? a.chapter?.title ?? a.course.name}`}
                  </div>
                  <div className="sub">
                    {CURRICULUM_LABEL[a.course.curriculum]} {a.course.name}
                    {a.course.code && ` ${a.course.code}`}
                    {a.topic && ` · ${a.topic.title}`}
                    {` · ${a.hints} hint${a.hints === 1 ? "" : "s"} · ${relativeTime(a.createdAt)}`}
                  </div>
                </div>
                <span className={clsx("tag", a.outcome === "correct_alone" && "good", (a.outcome === "incorrect" || a.status === "review") && "warn")}>
                  {statusLabel(a)}
                </span>
                <div className="btn-row" style={{ gap: 2 }}>
                  {a.conversationId && (
                    <Link className="btn ghost icon small" to={`/tutor/${a.conversationId}`} aria-label="Open conversation">
                      <MessageSquareText size={13} />
                    </Link>
                  )}
                  {a.status === "finished" && a.outcome && needsRetest(a.outcome) && (a.topic || a.chapter) && (
                    <button
                      className="btn ghost small"
                      disabled={start.isPending}
                      title="A fresh original question on the same topic"
                      onClick={() =>
                        open({ courseId: a.course.id, chapterId: a.chapter?.id ?? null, topicId: a.topic?.id ?? null, source: "generated" })
                      }
                    >
                      <RotateCcw size={13} /> Retry
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function StartForm({ busy, onStart }: { busy: boolean; onStart: (v: StartInput) => void }) {
  const { data: courses } = useCourses();
  const [courseId, setCourseId] = useState(0);
  const cid = courseId || courses?.[0]?.id || 0;
  const { data: course } = useCourse(cid || NaN);
  const [chapterId, setChapterId] = useState(0);
  const [topicId, setTopicId] = useState(0);
  const [source, setSource] = useState<"own" | "generated">("own");
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState("");
  const chapter = course?.chapters.find((c) => c.id === chapterId);
  const ok = source === "own" ? !!problem.trim() : !!chapterId;

  return (
    <form
      className="panel panel-pad solve-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        onStart({ courseId: cid, chapterId: chapterId || null, topicId: topicId || null, source, problem, attempt });
      }}
    >
      <div className="segmented" role="group" aria-label="Problem source">
        <button type="button" aria-pressed={source === "own"} onClick={() => setSource("own")}>
          My own problem
        </button>
        <button type="button" aria-pressed={source === "generated"} onClick={() => setSource("generated")}>
          Give me a question
        </button>
      </div>
      <div className="solve-place">
        <label className="field">
          <span>Course</span>
          <CourseSelect
            value={cid}
            onChange={(id) => {
              setCourseId(id);
              setChapterId(0);
              setTopicId(0);
            }}
          />
        </label>
        <label className="field">
          <span>Chapter{source === "own" && " (optional)"}</span>
          <select
            className="select"
            value={chapterId}
            onChange={(e) => {
              setChapterId(Number(e.target.value));
              setTopicId(0);
            }}
          >
            <option value={0}>{source === "own" ? "None" : "Choose a chapter…"}</option>
            {course?.chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Topic</span>
          <select className="select" value={topicId} onChange={(e) => setTopicId(Number(e.target.value))} disabled={!chapter}>
            <option value={0}>Whole chapter</option>
            {chapter?.topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      {source === "own" ? (
        <>
          <label className="field">
            <span>The problem: type or paste it ($x^2$ for maths). For a photo, attach it in the chat next.</span>
            <textarea className="textarea" rows={4} value={problem} onChange={(e) => setProblem(e.target.value)} maxLength={8000} />
          </label>
          <label className="field">
            <span>Your attempt so far (optional)</span>
            <textarea className="textarea" rows={3} value={attempt} onChange={(e) => setAttempt(e.target.value)} maxLength={8000} />
          </label>
        </>
      ) : (
        <p className="faint" style={{ fontSize: 13 }}>
          The tutor writes one original question in your course's exam style ({course?.curriculum === "sabis" ? "SABIS" : "Cambridge"}),
          then waits for your attempt.
        </p>
      )}
      <div className="btn-row" style={{ justifyContent: "space-between" }}>
        <span className="faint" style={{ fontSize: 12.5 }}>
          Nothing is sent until you press Send in the chat.
        </span>
        <button type="submit" className="btn primary" disabled={!ok || busy}>
          {busy ? <Spinner /> : <Lightbulb size={15} />} Start
        </button>
      </div>
    </form>
  );
}
