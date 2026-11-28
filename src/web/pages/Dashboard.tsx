import { AlarmClock, ArrowRight, Layers, NotebookPen, Plus, Target } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { ActivityItem, CourseSummary, Overview } from "@shared/api";
import {
  CURRICULA,
  CURRICULUM_LABEL,
  PAPER_STATUS_LABEL,
  TOPIC_STATUS_LABEL,
  type Curriculum,
  type PaperStatus,
  type TopicStatus,
} from "@shared/domain";
import { CourseDialog, ExamDialog } from "../components/dialogs";
import { CurriculumBadge, ErrorState, Loading, MasteryStrip, StatusGlyph } from "../components/ui";
import { useFlashcardDecks, useMistakes, useOverview } from "../lib/api";
import { daysLeftLabel, formatDate, greeting, localDate, minutesLabel, pct, relativeTime } from "../lib/format";

export function Dashboard() {
  const { data, isLoading, error, refetch } = useOverview();
  const [examOpen, setExamOpen] = useState(false);
  const [newCourse, setNewCourse] = useState<Curriculum | null>(null);
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState error={error} retry={refetch} />;

  const next = data.upcomingExams[0];
  const now = new Date();

  return (
    <div className="page">
      <header className="masthead">
        <div>
          <div className="eyebrow">
            {now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          </div>
          <h1>
            {greeting(now)}
            <em>.</em>
          </h1>
          <p className="summary">
            <Summary data={data} />
          </p>
        </div>
        <div className="stat-row">
          <div className="stat">
            <div className="num">
              {data.streak}
              <small>d</small>
            </div>
            <span className="eyebrow">Streak</span>
          </div>
          <div className="stat">
            <div className="num">{minutesLabel(data.minutesThisWeek)}</div>
            <span className="eyebrow">Last 7 days</span>
          </div>
          {next && (
            <div className="stat" data-color={next.course.color}>
              <div className="num" style={{ color: "var(--cc)" }}>
                {next.daysLeft}
                <small>d</small>
              </div>
              <span className="eyebrow">To next exam</span>
            </div>
          )}
        </div>
      </header>

      <UpNext data={data} onAddExam={() => setExamOpen(true)} />

      <div className="dash-grid">
        <div className="col">
          {CURRICULA.map((cur) => (
            <Ledger
              key={cur}
              curriculum={cur}
              courses={data.courses[cur]}
              totals={data.totals[cur]}
              onAdd={() => setNewCourse(cur)}
            />
          ))}
        </div>

        <div className="col">
          <section>
            <div className="section-head">
              <h2>Countdown</h2>
              <div className="btn-row">
                <button className="btn ghost small" onClick={() => setExamOpen(true)}>
                  <Plus size={14} /> Exam
                </button>
                <Link to="/exams" className="btn ghost small">
                  All <ArrowRight size={14} />
                </Link>
              </div>
            </div>
            {data.upcomingExams.length === 0 ? (
              <div className="empty">
                <strong>No upcoming exams.</strong>
                <span>Add your SABIS tests and Cambridge papers to get countdowns and readiness.</span>
                <button className="btn small" onClick={() => setExamOpen(true)}>
                  <Plus size={14} /> Add an exam
                </button>
              </div>
            ) : (
              <div>
                {data.upcomingExams.map((e) => (
                  <Link key={e.id} to={`/exams#exam-${e.id}`} className="cd-item" data-color={e.course.color}>
                    <div className="cd-days">
                      {e.daysLeft}
                      <small>{e.daysLeft === 1 ? "day" : "days"}</small>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <h4>{e.title}</h4>
                      <div className="sub">
                        <span>
                          {e.course.name}
                          {e.course.code && ` ${e.course.code}`}
                        </span>
                        <span>·</span>
                        <span>{formatDate(e.date, { weekday: "short", day: "numeric", month: "short" })}</span>
                        {e.coverage.total > 0 && (
                          <>
                            <span>·</span>
                            <span>{pct(e.coverage.mastery)}% ready</span>
                          </>
                        )}
                      </div>
                      {e.coverage.total > 0 && <MasteryStrip counts={e.coverage.counts} thin />}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="section-head">
              <h2>This fortnight</h2>
              <Link to="/history" className="btn ghost small">
                History <ArrowRight size={14} />
              </Link>
            </div>
            <Fortnight days={data.days} today={data.today} />
          </section>

          <DueMistakes />

          <section>
            <div className="section-head">
              <h2>Needs attention</h2>
            </div>
            {data.attention.length === 0 ? (
              <p className="faint" style={{ fontSize: 14 }}>
                Nothing urgent. Topics appear here when an exam is close and they're still weak, or when
                something you're learning hasn't been revisited for 10 days.
              </p>
            ) : (
              <div className="list">
                {data.attention.map((a) => (
                  <Link key={a.topic.id} to={`/topics/${a.topic.id}`} className="list-item" data-color={a.course.color}>
                    <StatusGlyph status={a.topic.status} />
                    <div className="grow">
                      <div className="title">{a.topic.title}</div>
                      <div className="sub">
                        {a.course.name}
                        {a.course.code && ` ${a.course.code}`} · {a.chapterTitle}
                      </div>
                    </div>
                    <span className="tag warn">{a.reason}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="section-head">
              <h2>Recent</h2>
            </div>
            {data.recent.length === 0 ? (
              <p className="faint" style={{ fontSize: 14 }}>
                Your activity will appear here.
              </p>
            ) : (
              <div className="list">
                {data.recent.slice(0, 8).map((a) => (
                  <ActivityRow key={a.id} a={a} />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <ExamDialog open={examOpen} onClose={() => setExamOpen(false)} />
      <CourseDialog
        open={newCourse !== null}
        onClose={() => setNewCourse(null)}
        defaultCurriculum={newCourse ?? "sabis"}
      />
    </div>
  );
}

/** The four things worth doing next, each one click away. */
function UpNext({ data, onAddExam }: { data: Overview; onAddExam: () => void }) {
  const cards = useFlashcardDecks().data?.reduce((n, d) => n + d.due, 0) ?? 0;
  const mistakes = useMistakes({ status: "open", due: true }).data?.length ?? 0;
  const next = data.upcomingExams[0];
  const focus = data.attention[0];
  return (
    <section className="up-next" aria-label="Up next">
      <Link to="/cards" className={cards ? "un-tile" : "un-tile quiet"}>
        <span className="un-icon"><Layers size={16} /></span>
        <span className="un-num tnum">{cards}</span>
        <span className="un-label">{cards === 1 ? "flashcard due" : "flashcards due"}</span>
        <span className="un-sub">{cards ? "Review now, about " + Math.max(1, Math.round(cards * 0.25)) + " min" : "All caught up"}</span>
      </Link>
      <Link to="/mistakes" className={mistakes ? "un-tile" : "un-tile quiet"}>
        <span className="un-icon"><NotebookPen size={16} /></span>
        <span className="un-num tnum">{mistakes}</span>
        <span className="un-label">{mistakes === 1 ? "mistake to retest" : "mistakes to retest"}</span>
        <span className="un-sub">{mistakes ? "An original question on each" : "Nothing due today"}</span>
      </Link>
      {next ? (
        <Link to="/revise" className="un-tile" data-color={next.course.color}>
          <span className="un-icon cc"><AlarmClock size={16} /></span>
          <span className="un-num tnum">
            {next.daysLeft}
            <small>{next.daysLeft === 1 ? " day" : " days"}</small>
          </span>
          <span className="un-label">to {next.title}</span>
          <span className="un-sub">
            {next.coverage.total ? `${pct(next.coverage.mastery)}% ready · plan revision` : "Plan revision"}
          </span>
        </Link>
      ) : (
        <button type="button" className="un-tile quiet" onClick={onAddExam}>
          <span className="un-icon"><AlarmClock size={16} /></span>
          <span className="un-num">—</span>
          <span className="un-label">no exam scheduled</span>
          <span className="un-sub">Add one for a countdown</span>
        </button>
      )}
      {focus ? (
        <Link to={`/topics/${focus.topic.id}`} className="un-tile" data-color={focus.course.color}>
          <span className="un-icon cc"><Target size={16} /></span>
          <span className="un-focus">{focus.topic.title}</span>
          <span className="un-sub">
            {focus.course.name} · {focus.reason}
          </span>
        </Link>
      ) : (
        <div className="un-tile quiet">
          <span className="un-icon"><Target size={16} /></span>
          <span className="un-focus">No weak spots flagged</span>
          <span className="un-sub">Weak topics near an exam appear here</span>
        </div>
      )}
    </section>
  );
}

function Summary({ data }: { data: Overview }) {
  const next = data.upcomingExams[0];
  const parts: ReactNode[] = [];
  if (next) {
    parts.push(
      <span key="exam">
        Next up: <b>{next.title}</b> ({next.course.name}
        {next.course.code && ` ${next.course.code}`}) {daysLeftLabel(next.daysLeft)}.{" "}
      </span>,
    );
  }
  const studiedToday = data.days.at(-1)?.minutes ?? 0;
  if (studiedToday > 0) {
    parts.push(
      <span key="today">
        You've studied <b>{minutesLabel(studiedToday)}</b> today.{" "}
      </span>,
    );
  } else if (data.streak > 0) {
    parts.push(<span key="streak">Log a session today to keep your {data.streak}-day streak. </span>);
  }
  if (data.attention.length) {
    parts.push(
      <span key="att">
        <b>{data.attention.length}</b> topic{data.attention.length > 1 ? "s" : ""} could use a look.
      </span>,
    );
  }
  if (!parts.length)
    return (
      <>
        A clear day. Press <span className="kbd">⌘K</span> to jump to any topic, or <span className="kbd">L</span> to log a
        session.
      </>
    );
  return <>{parts}</>;
}

function Ledger({
  curriculum,
  courses,
  totals,
  onAdd,
}: {
  curriculum: Curriculum;
  courses: CourseSummary[];
  totals: Overview["totals"][Curriculum];
  onAdd: () => void;
}) {
  return (
    <section data-curriculum={curriculum}>
      <div className="ledger-head">
        <CurriculumBadge curriculum={curriculum} />
        <h2>{curriculum === "sabis" ? "School courses" : "AS & A Levels"}</h2>
        <div className="agg">
          {totals.total > 0 && (
            <>
              <MasteryStrip counts={totals.counts} thin />
              <span className="tnum">{pct(totals.mastery)}%</span>
            </>
          )}
          <button
            className="btn ghost icon small"
            onClick={onAdd}
            aria-label={`Add ${CURRICULUM_LABEL[curriculum]} course`}
          >
            <Plus size={15} />
          </button>
        </div>
      </div>
      {courses.length === 0 && (
        <div className="empty" style={{ marginTop: 12 }}>
          <strong>No {CURRICULUM_LABEL[curriculum]} courses.</strong>
          <button className="btn small" onClick={onAdd}>
            <Plus size={14} /> Add course
          </button>
        </div>
      )}
      {courses.map((c) => (
        <Link key={c.id} to={`/courses/${c.id}`} className="course-row" data-color={c.color}>
          <span className="bar" />
          <div style={{ minWidth: 0 }}>
            <div className="name">
              <h3>{c.name}</h3>
              {c.code && <span className="code">{c.code}</span>}
              {c.papers.length > 0 && (
                <span className="paper-chips" aria-label="Papers">
                  {c.papers.map((p) => (
                    <span
                      key={p.id}
                      className={`paper-chip ${p.status}`}
                      title={`${p.code} ${p.name}: ${PAPER_STATUS_LABEL[p.status]}`}
                    >
                      {p.status === "completed" ? "✓ " : ""}
                      {p.short}
                    </span>
                  ))}
                </span>
              )}
            </div>
            <div className="meta">
              {c.chapterCount === 0 ? (
                <span>No chapters yet. Import your outline</span>
              ) : (
                <span>
                  {c.chapterCount} chapters · {totalOf(c)} topics
                </span>
              )}
              {c.minutesThisWeek > 0 && <span>{minutesLabel(c.minutesThisWeek)} this week</span>}
              {c.nextExam && (
                <span className="soon">
                  {c.nextExam.title} {daysLeftLabel(c.nextExam.daysLeft)}
                </span>
              )}
            </div>
          </div>
          <div className="strip-cell">
            <MasteryStrip counts={c.counts} />
          </div>
          <div className="pct">
            {pct(c.mastery)}
            <small>%</small>
          </div>
        </Link>
      ))}
    </section>
  );
}

function totalOf(c: CourseSummary) {
  return c.counts.not_started + c.counts.learning + c.counts.reviewing + c.counts.confident;
}

function Fortnight({ days, today }: { days: Overview["days"]; today: string }) {
  const max = Math.max(60, ...days.map((d) => d.minutes));
  const total = days.reduce((s, d) => s + d.minutes, 0);
  return (
    <div>
      <div className="fortnight" role="img" aria-label={`${minutesLabel(total)} studied in the last 14 days`}>
        {days.map((d) => (
          <div
            key={d.date}
            className={d.date === today ? "day today" : "day"}
            title={`${formatDate(d.date)} · ${minutesLabel(d.minutes)}`}
          >
            <div
              className={d.minutes ? "col-bar on" : "col-bar"}
              style={{ height: `${Math.max(3, (d.minutes / max) * 70)}px` }}
            />
            <span className="d">{localDate(d.date).toLocaleDateString(undefined, { weekday: "narrow" })}</span>
          </div>
        ))}
      </div>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 10 }}>
        {total
          ? `${minutesLabel(total)} across ${days.filter((d) => d.minutes).length} days`
          : "No sessions logged in the last two weeks."}
      </p>
    </div>
  );
}

function ActivityRow({ a }: { a: ActivityItem }) {
  let text: ReactNode = null;
  switch (a.kind) {
    case "topic_status": {
      const to = a.data.to as TopicStatus;
      text = (
        <>
          <b style={{ fontWeight: 500 }}>{a.topic?.title ?? "A topic"}</b> → {TOPIC_STATUS_LABEL[to] ?? to}
        </>
      );
      break;
    }
    case "session_logged":
      text = (
        <>
          Studied {minutesLabel(Number(a.data.minutes) || 0)}
          {a.topic ? <> · {a.topic.title}</> : null}
        </>
      );
      break;
    case "exam_created":
      text = <>Added exam “{String(a.data.title ?? "")}”</>;
      break;
    case "outline_imported":
      text = <>Imported {String(a.data.chapters)} chapters</>;
      break;
    case "course_created":
      text = <>Course created</>;
      break;
    case "paper_status":
      text = (
        <>
          {String(a.data.paper)} → {PAPER_STATUS_LABEL[a.data.to as PaperStatus] ?? String(a.data.to)}
        </>
      );
      break;
  }
  const href = a.topic ? `/topics/${a.topic.id}` : a.course ? `/courses/${a.course.id}` : "/";
  return (
    <Link to={href} className="list-item" data-color={a.course?.color ?? "slate"}>
      {a.kind === "topic_status" ? (
        <StatusGlyph status={a.data.to as TopicStatus} size={14} />
      ) : (
        <span className="course-dot" />
      )}
      <div className="grow">
        <div className="title" style={{ fontSize: 13.5 }}>
          {text}
        </div>
        <div className="sub">{a.course ? `${a.course.name}${a.course.code ? ` ${a.course.code}` : ""}` : ""}</div>
      </div>
      <span className="faint" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
        {relativeTime(a.createdAt)}
      </span>
    </Link>
  );
}

function DueMistakes() {
  const { data } = useMistakes({ status: "open", due: true });
  if (!data?.length) return null;
  return (
    <section>
      <div className="section-head">
        <h2>Mistakes to revisit</h2>
        <Link to="/mistakes" className="btn ghost small">
          Notebook <ArrowRight size={14} />
        </Link>
      </div>
      <div className="list">
        {data.slice(0, 5).map((m) => (
          <Link
            key={m.id}
            to={`/tutor/new?courseId=${m.course.id}&mode=review${m.topic ? `&topicId=${m.topic.id}` : ""}`}
            className="list-item"
            data-color={m.course.color}
          >
            <span className="course-dot" />
            <div className="grow">
              <div className="title">{m.summary}</div>
              <div className="sub">
                {m.course.name}
                {m.course.code && ` ${m.course.code}`}
                {m.topic && ` · ${m.topic.title}`}
                {m.occurrences > 1 && ` · seen ${m.occurrences}×`}
              </div>
            </div>
            <span className="tag warn">Review</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
