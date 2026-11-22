/**
 * Flashcards: decks per course, spaced-repetition review sessions, and a simple
 * card manager (add, edit, suspend, delete). Intervals come from shared/srs.ts and
 * are capped so every card comes back before the course's next exam.
 */
import clsx from "clsx";
import { Eye, Layers, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Flashcard } from "@shared/api";
import { CURRICULUM_LABEL, todayISO } from "@shared/domain";
import { SRS_RATINGS, SRS_RATING_LABEL, intervalLabel, previewIntervals, type SrsRating } from "@shared/srs";
import { Markdown } from "../components/Markdown";
import { ErrorState, Loading, Modal, errorMessage, useToast } from "../components/ui";
import { useCourse, useCreateCards, useDeleteCard, useFlashcardDecks, useFlashcards, useReviewCard, useUpdateCard } from "../lib/api";
import { formatDate } from "../lib/format";
import { CourseSelect } from "./NotesPage";

const examLine = (e: { title: string; daysToExam: number }) =>
  `${e.title} ${e.daysToExam === 0 ? "today" : e.daysToExam === 1 ? "tomorrow" : `in ${e.daysToExam} days`}`;

export function CardsPage() {
  const [search, setSearch] = useSearchParams();
  const review = search.get("review");
  if (review) return <ReviewSession courseId={review === "all" ? 0 : Number(review)} onExit={() => setSearch({})} />;
  return <DecksView />;
}

// ---------------------------------------------------------------- decks

function DecksView() {
  const [search, setSearch] = useSearchParams();
  const { data: decks, isLoading, error, refetch } = useFlashcardDecks();
  const manage = Number(search.get("course")) || 0;
  const [adding, setAdding] = useState(false);
  const totalDue = decks?.reduce((n, d) => n + d.due, 0) ?? 0;

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Flashcards</span>
          <h1>{totalDue ? `${totalDue} card${totalDue > 1 ? "s" : ""} due today` : "Nothing due right now"}</h1>
          <p className="lede">
            Cards come back just before you'd forget them: sooner when you find them hard, later when they're easy, and
            always at least once before the course's next exam.
          </p>
        </div>
        <div className="btn-row">
          <button className="btn" onClick={() => setAdding(true)}>
            <Plus size={15} /> Add card
          </button>
          {totalDue > 0 && (
            <Link className="btn primary" to="/cards?review=all">
              <Play size={15} /> Review all due
            </Link>
          )}
        </div>
      </header>

      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} retry={refetch} />
      ) : !decks?.length ? (
        <div className="empty">
          <strong>No flashcards yet.</strong>
          <span>
            Open a <Link to="/notes">revision note</Link> and press Make flashcards, or add a card yourself.
          </span>
        </div>
      ) : (
        <div className="list">
          {decks.map((d) => (
            <div key={d.course.id} className={clsx("list-item deck-row", manage === d.course.id && "active")} data-color={d.course.color}>
              <span className="course-dot" />
              <button className="grow deck-main" onClick={() => setSearch(manage === d.course.id ? {} : { course: String(d.course.id) })}>
                <div className="title">
                  {CURRICULUM_LABEL[d.course.curriculum]} {d.course.name}
                  {d.course.code && ` ${d.course.code}`}
                </div>
                <div className="sub">
                  {d.total} card{d.total > 1 ? "s" : ""}
                  {d.newCards > 0 && ` · ${d.newCards} new`}
                  {d.reviewedToday > 0 && ` · ${d.reviewedToday} reviewed today`}
                  {d.nextExam && ` · ${examLine(d.nextExam)}`}
                </div>
              </button>
              {d.due > 0 ? (
                <Link className="btn small primary" to={`/cards?review=${d.course.id}`}>
                  Review {d.due}
                </Link>
              ) : (
                <span className="tag">Done for today</span>
              )}
            </div>
          ))}
        </div>
      )}

      {manage > 0 && <CardManager courseId={manage} />}
      {adding && <CardDialog onClose={() => setAdding(false)} defaultCourseId={manage} />}
    </div>
  );
}

function CardManager({ courseId }: { courseId: number }) {
  const { data, isLoading } = useFlashcards({ courseId });
  const update = useUpdateCard();
  const del = useDeleteCard();
  const [editing, setEditing] = useState<Flashcard | null>(null);
  if (isLoading || !data) return <Loading />;
  return (
    <section className="card-manager">
      <h2>
        <Layers size={16} /> All cards ({data.length})
      </h2>
      <ul className="card-table">
        {data.map((c) => (
          <li key={c.id} className={clsx(c.suspended && "suspended")}>
            <div className="grow">
              <Markdown source={c.front} />
              <div className="faint sub">
                {c.topic ? `${c.topic.title} · ` : ""}
                {c.suspended
                  ? "Suspended"
                  : c.isDue
                    ? "Due now"
                    : `Next ${formatDate(c.due, { day: "numeric", month: "short" })}`}
                {c.lapses > 0 && ` · forgotten ${c.lapses}×`}
              </div>
            </div>
            <div className="btn-row" style={{ gap: 2 }}>
              <button className="btn ghost icon small" aria-label="Edit card" onClick={() => setEditing(c)}>
                <Pencil size={13} />
              </button>
              <button
                className="btn ghost icon small"
                aria-label={c.suspended ? "Resume card" : "Suspend card"}
                title={c.suspended ? "Resume: show it in reviews again" : "Suspend: stop showing it in reviews"}
                onClick={() => update.mutate({ id: c.id, suspended: !c.suspended })}
              >
                {c.suspended ? <Play size={13} /> : <Pause size={13} />}
              </button>
              <button
                className="btn ghost icon small"
                aria-label="Delete card"
                onClick={() => window.confirm("Delete this card and its review history?") && del.mutate(c.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing && <CardDialog card={editing} onClose={() => setEditing(null)} defaultCourseId={courseId} />}
    </section>
  );
}

function CardDialog({ card, onClose, defaultCourseId }: { card?: Flashcard; onClose: () => void; defaultCourseId: number }) {
  const [courseId, setCourseId] = useState(card?.course.id ?? defaultCourseId);
  const { data: course } = useCourse(courseId || NaN);
  const [topicId, setTopicId] = useState(card?.topic?.id ?? 0);
  const [front, setFront] = useState(card?.front ?? "");
  const [back, setBack] = useState(card?.back ?? "");
  const create = useCreateCards();
  const update = useUpdateCard();
  const toast = useToast();
  const ok = !!courseId && front.trim() && back.trim();
  return (
    <Modal
      open
      onClose={onClose}
      title={card ? "Edit card" : "Add a flashcard"}
      onSubmit={() => {
        if (!ok) return;
        const done = { onSuccess: () => onClose(), onError: (e: unknown) => toast(errorMessage(e), "error") };
        if (card) update.mutate({ id: card.id, front: front.trim(), back: back.trim() }, done);
        else
          create.mutate(
            { courseId, topicId: topicId || null, origin: "manual", cards: [{ front: front.trim(), back: back.trim() }] },
            done,
          );
      }}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!ok}>
            {card ? "Save" : "Add card"}
          </button>
        </>
      }
    >
      {!card && (
        <>
          <label className="field">
            <span>Course</span>
            <CourseSelect
              all={!courseId}
              value={courseId}
              onChange={(id) => {
                setCourseId(id);
                setTopicId(0);
              }}
            />
          </label>
          <label className="field">
            <span>Topic (optional)</span>
            <select className="select" value={topicId} onChange={(e) => setTopicId(Number(e.target.value))} disabled={!course}>
              <option value={0}>None</option>
              {course?.chapters.map((ch) => (
                <optgroup key={ch.id} label={ch.title}>
                  {ch.topics.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        </>
      )}
      <label className="field">
        <span>Front (question or prompt; $x^2$ for maths)</span>
        <textarea className="textarea" rows={2} value={front} onChange={(e) => setFront(e.target.value)} autoFocus />
      </label>
      <label className="field">
        <span>Back (answer)</span>
        <textarea className="textarea" rows={3} value={back} onChange={(e) => setBack(e.target.value)} />
      </label>
    </Modal>
  );
}

// ---------------------------------------------------------------- review

function ReviewSession({ courseId, onExit }: { courseId: number; onExit: () => void }) {
  const { data, isLoading, error, refetch } = useFlashcards({ courseId: courseId || undefined, due: true });
  const reviewCard = useReviewCard();
  const toast = useToast();
  // The queue is fixed when the session starts; "Again" puts a card back at the end.
  const [queue, setQueue] = useState<Flashcard[] | null>(null);
  const [shown, setShown] = useState(false);
  const [stats, setStats] = useState({ done: 0, again: 0 });
  const today = useMemo(() => todayISO(), []);

  useEffect(() => {
    if (data && queue === null) setQueue(data);
  }, [data, queue]);

  const card = queue?.[0];
  const preview = card ? previewIntervals(card, today, card.daysToExam) : null;

  const rate = (rating: SrsRating) => {
    if (!card || reviewCard.isPending) return;
    reviewCard.mutate(
      { id: card.id, rating },
      {
        onSuccess: (updated) => {
          setQueue((q) => {
            const rest = (q ?? []).slice(1);
            return rating === 1 ? [...rest, updated] : rest;
          });
          setStats((s) => ({ done: s.done + (rating === 1 ? 0 : 1), again: s.again + (rating === 1 ? 1 : 0) }));
          setShown(false);
        },
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (!shown && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setShown(true);
      } else if (shown && ["1", "2", "3", "4"].includes(e.key)) rate(Number(e.key) as SrsRating);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isLoading || (data && queue === null)) return <Loading />;
  if (error) return <ErrorState error={error} retry={refetch} />;

  return (
    <div className="page narrow review-page">
      <header className="page-head">
        <div>
          <span className="eyebrow">
            <Link to="/cards">Flashcards</Link> · {card ? `${queue!.length} left` : "Finished"}
          </span>
          {card && (
            <p className="faint" style={{ fontSize: 13 }}>
              {CURRICULUM_LABEL[card.course.curriculum]} {card.course.name}
              {card.course.code && ` ${card.course.code}`}
              {card.topic && ` · ${card.topic.title}`}
            </p>
          )}
        </div>
        <button className="btn ghost" onClick={onExit}>
          End session
        </button>
      </header>

      {!card ? (
        <div className="empty">
          <strong>{stats.done ? `Done: ${stats.done} card${stats.done > 1 ? "s" : ""} reviewed.` : "No cards due."}</strong>
          <span>{stats.again ? `You pressed Again ${stats.again}× and went through those cards again.` : "Come back when more are due."}</span>
          <button className="btn small" onClick={onExit}>
            Back to decks
          </button>
        </div>
      ) : (
        <div className="flashcard" data-color={card.course.color}>
          <div className="flashcard-face">
            <Markdown source={card.front} />
          </div>
          {shown ? (
            <>
              <div className="flashcard-face back">
                <Markdown source={card.back} />
              </div>
              <div className="rate-row" role="group" aria-label="How well did you know it?">
                {SRS_RATINGS.map((r) => (
                  <button
                    key={r}
                    className={clsx("btn rate", `rate-${r}`)}
                    onClick={() => rate(r)}
                    disabled={reviewCard.isPending}
                    title={`Key ${r}`}
                  >
                    <strong>{SRS_RATING_LABEL[r]}</strong>
                    <span className="faint">{intervalLabel(preview![r])}</span>
                  </button>
                ))}
              </div>
              {card.daysToExam != null && card.daysToExam >= 2 && (
                <p className="faint center" style={{ fontSize: 12 }}>
                  Intervals are capped so this card comes back before your exam in {card.daysToExam} days.
                </p>
              )}
            </>
          ) : (
            <button className="btn primary show-answer" onClick={() => setShown(true)}>
              <Eye size={15} /> Show answer <span className="kbd">Space</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
