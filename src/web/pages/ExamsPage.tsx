import { Pencil, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import type { ExamWithCourse } from "@shared/api";
import { CURRICULA, CURRICULUM_LABEL, EXAM_KIND_LABEL, type Curriculum } from "@shared/domain";
import { ExamDialog } from "../components/dialogs";
import { CurriculumBadge, ErrorState, Loading, MasteryStrip } from "../components/ui";
import { useExams } from "../lib/api";
import { daysLeftLabel, localDate, pct } from "../lib/format";

export function ExamsPage() {
  const { data, isLoading, error, refetch } = useExams();
  const [scope, setScope] = useState<"all" | Curriculum>("all");
  const [dialog, setDialog] = useState<{ exam?: ExamWithCourse } | null>(null);
  const { hash } = useLocation();

  useEffect(() => {
    if (!hash || !data) return;
    document.querySelector(hash)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [hash, data]);

  const { upcoming, past } = useMemo(() => {
    const list = (data ?? []).filter((e) => scope === "all" || e.course.curriculum === scope);
    return {
      upcoming: list.filter((e) => e.daysLeft >= 0),
      past: list.filter((e) => e.daysLeft < 0).reverse(),
    };
  }, [data, scope]);

  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState error={error} retry={refetch} />;

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Exams & plans</span>
          <h1>What's coming up</h1>
          <p className="lede">
            Link each exam to the topics it covers. Readiness is your weighted mastery across exactly those topics,
            so you can see where to spend the days you have left.
          </p>
        </div>
        <button className="btn primary" onClick={() => setDialog({})}>
          <Plus size={15} /> Add exam
        </button>
      </header>

      <div className="segmented" role="group" aria-label="Curriculum filter" style={{ marginBottom: 18 }}>
        <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>
          All
        </button>
        {CURRICULA.map((c) => (
          <button key={c} aria-pressed={scope === c} onClick={() => setScope(c)}>
            {CURRICULUM_LABEL[c]}
          </button>
        ))}
      </div>

      {upcoming.length === 0 ? (
        <div className="empty">
          <strong>No upcoming exams{scope !== "all" ? ` for ${CURRICULUM_LABEL[scope]}` : ""}.</strong>
          <span>Add school tests, mocks and your Cambridge papers as soon as you know the dates.</span>
          <button className="btn small" onClick={() => setDialog({})}>
            <Plus size={14} /> Add exam
          </button>
        </div>
      ) : (
        upcoming.map((e) => <ExamCard key={e.id} exam={e} onEdit={() => setDialog({ exam: e })} />)
      )}

      {past.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>Past</h2>
          </div>
          {past.map((e) => (
            <ExamCard key={e.id} exam={e} onEdit={() => setDialog({ exam: e })} />
          ))}
        </section>
      )}

      <ExamDialog open={dialog !== null} onClose={() => setDialog(null)} exam={dialog?.exam} />
    </div>
  );
}

function ExamCard({ exam: e, onEdit }: { exam: ExamWithCourse; onEdit: () => void }) {
  const d = localDate(e.date);
  const weak = e.coverage.counts.not_started + e.coverage.counts.learning;
  return (
    <article id={`exam-${e.id}`} className={e.daysLeft < 0 ? "exam-card past" : "exam-card"} data-color={e.course.color}>
      <div className="exam-date">
        <div className="m">{d.toLocaleDateString(undefined, { month: "short" })}</div>
        <div className="d">{d.getDate()}</div>
        <div className="y">{d.toLocaleDateString(undefined, { weekday: "short" })}</div>
      </div>
      <div style={{ minWidth: 0 }}>
        <h3>{e.title}</h3>
        <div className="sub">
          <CurriculumBadge curriculum={e.course.curriculum} />
          <Link to={`/courses/${e.course.id}`}>
            {e.course.name}
            {e.course.code && ` ${e.course.code}`}
          </Link>
          <span>· {EXAM_KIND_LABEL[e.kind]}</span>
          {e.paper && <span>· {e.paper}</span>}
          <span>· {daysLeftLabel(e.daysLeft)}</span>
        </div>
        {e.coverage.total > 0 ? (
          <div className="readiness">
            <MasteryStrip counts={e.coverage.counts} />
            <span>
              <b className="tnum">{pct(e.coverage.mastery)}%</b> ready · {e.coverage.total} topics
              {weak > 0 && e.daysLeft >= 0 && ` · ${weak} still weak`}
            </span>
          </div>
        ) : (
          <p className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>
            No topics linked. Edit to choose what this exam covers.
          </p>
        )}
        {e.notes && (
          <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
            {e.notes}
          </p>
        )}
      </div>
      <div className="actions">
        <button className="btn ghost small" onClick={onEdit}>
          <Pencil size={13} /> Edit
        </button>
      </div>
    </article>
  );
}
