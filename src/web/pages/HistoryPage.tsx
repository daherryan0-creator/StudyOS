import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { SessionWithRefs } from "@shared/api";
import { SessionDialog } from "../components/dialogs";
import { ErrorState, Loading } from "../components/ui";
import { useDeleteSession, useSessions } from "../lib/api";
import { formatDate, minutesLabel } from "../lib/format";

export function HistoryPage() {
  const { data, isLoading, error, refetch } = useSessions(500);
  const del = useDeleteSession();
  const [logOpen, setLogOpen] = useState(false);

  const { days, byCourse, total } = useMemo(() => {
    const days = new Map<string, SessionWithRefs[]>();
    const byCourse = new Map<number, { name: string; color: string; minutes: number }>();
    let total = 0;
    for (const s of data ?? []) {
      days.set(s.date, [...(days.get(s.date) ?? []), s]);
      const c = byCourse.get(s.course.id) ?? {
        name: `${s.course.name}${s.course.code ? ` ${s.course.code}` : ""}`,
        color: s.course.color,
        minutes: 0,
      };
      c.minutes += s.minutes;
      byCourse.set(s.course.id, c);
      total += s.minutes;
    }
    return { days: [...days.entries()], byCourse: [...byCourse.entries()].sort((a, b) => b[1].minutes - a[1].minutes), total };
  }, [data]);

  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState error={error} retry={refetch} />;
  const max = Math.max(1, ...byCourse.map(([, c]) => c.minutes));

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Study history</span>
          <h1>{total ? minutesLabel(total) : "Nothing logged yet"}</h1>
          <p className="lede">
            {data.length
              ? `${data.length} sessions${data.length === 500 ? " (most recent 500)" : ""}. Everything is stored on this computer.`
              : "Log study time with the timer on any topic, or press L anywhere."}
          </p>
        </div>
        <button className="btn primary" onClick={() => setLogOpen(true)}>
          <Plus size={15} /> Log study
        </button>
      </header>

      {byCourse.length > 0 && (
        <section className="panel panel-pad" style={{ marginBottom: 30 }}>
          <div className="eyebrow" style={{ marginBottom: 12 }}>
            Time by course
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {byCourse.map(([id, c]) => (
              <Link
                key={id}
                to={`/courses/${id}`}
                data-color={c.color}
                style={{ display: "grid", gridTemplateColumns: "minmax(0,170px) 1fr 64px", gap: 12, alignItems: "center", fontSize: 13.5 }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
                <span style={{ height: 8, borderRadius: 99, background: "var(--line)", overflow: "hidden" }}>
                  <span
                    style={{ display: "block", height: "100%", width: `${(c.minutes / max) * 100}%`, background: "var(--cc)", borderRadius: 99 }}
                  />
                </span>
                <span className="tnum faint" style={{ textAlign: "right" }}>
                  {minutesLabel(c.minutes)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {days.map(([date, sessions]) => (
        <section key={date} className="history-day">
          <div className="eyebrow">
            <span>{formatDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
            <span>{minutesLabel(sessions.reduce((s, x) => s + x.minutes, 0))}</span>
          </div>
          <div className="list">
            {sessions.map((s) => (
              <div key={s.id} className="list-item" data-color={s.course.color}>
                <span className="course-dot" />
                <div className="grow">
                  <div className="title">
                    <Link to={`/courses/${s.course.id}`}>
                      {s.course.name}
                      {s.course.code && ` ${s.course.code}`}
                    </Link>
                    {s.topic && (
                      <>
                        <span className="faint"> · </span>
                        <Link to={`/topics/${s.topic.id}`}>{s.topic.title}</Link>
                      </>
                    )}
                  </div>
                  {s.note && <div className="sub">{s.note}</div>}
                </div>
                <span className="tnum" style={{ fontSize: 13.5 }}>
                  {minutesLabel(s.minutes)}
                </span>
                <button
                  className="btn ghost icon small"
                  aria-label="Delete session"
                  onClick={() => window.confirm("Delete this session?") && del.mutate(s.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </section>
      ))}

      <SessionDialog open={logOpen} onClose={() => setLogOpen(false)} />
    </div>
  );
}
