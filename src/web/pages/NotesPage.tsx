/**
 * Revision notes: concise notes per topic or chapter, drafted by AI from the
 * student's own materials (with validated citations) or written by hand, always
 * editable. A note can be turned into flashcards.
 */
import clsx from "clsx";
import { Layers, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { CardSuggestion, ConsentRequired, RevisionNote } from "@shared/api";
import { CURRICULA, CURRICULUM_LABEL } from "@shared/domain";
import { Markdown, withCitationLinks } from "../components/Markdown";
import { ConsentDialog } from "../components/materials";
import { ConfirmDialog, ErrorState, Loading, Modal, Spinner, errorMessage, useToast } from "../components/ui";
import {
  ConsentRequiredError,
  useAiStatus,
  useCourse,
  useCourses,
  useCreateCards,
  useCreateNote,
  useDeleteNote,
  useDraftNote,
  useFlashcards,
  useNote,
  useNotes,
  useSuggestCards,
  useUpdateNote,
} from "../lib/api";
import { relativeTime } from "../lib/format";

type Consent = { info: ConsentRequired["consentRequired"]; retry: () => void } | null;

/** Label of the model a one-off AI request will use (the default model). */
export function useDefaultModelLabel(): { label: string | null; ready: boolean } {
  const { data } = useAiStatus();
  const m = data?.models.find((x) => x.id === data.defaultModel);
  const label = m ? (m.provider === "chatgpt" ? `${m.label} (your ChatGPT plan)` : m.label) : null;
  return { label, ready: !!m?.available };
}

export function CourseSelect({ value, onChange, all }: { value: number; onChange: (id: number) => void; all?: boolean }) {
  const { data: courses } = useCourses();
  return (
    <select className="select" style={{ width: "auto", maxWidth: "100%" }} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Course">
      {all && <option value={0}>All courses</option>}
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
  );
}

const originText = (n: { origin: "ai" | "manual"; edited: boolean }) =>
  n.origin === "manual" ? "Written by you" : n.edited ? "AI draft, edited by you" : "AI draft";

function ConsentGate({ consent, setConsent }: { consent: Consent; setConsent: (c: Consent) => void }) {
  return (
    <ConsentDialog
      info={consent?.info ?? null}
      onClose={() => setConsent(null)}
      onGranted={() => {
        const retry = consent?.retry;
        setConsent(null);
        retry?.();
      }}
    />
  );
}

// ---------------------------------------------------------------------- list

export function NotesListPage() {
  const [search, setSearch] = useSearchParams();
  const courseId = Number(search.get("course")) || 0;
  const { data, isLoading, error, refetch } = useNotes({ courseId: courseId || undefined });
  const [creating, setCreating] = useState<"ai" | "manual" | null>(null);

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Revision notes</span>
          <h1>Short notes to revise from</h1>
          <p className="lede">
            One page per topic or chapter: key ideas, definitions, formulas, exam method, common mistakes and a quick check.
            AI drafts come from your own materials and mark what they took from them. You can edit everything.
          </p>
        </div>
        <div className="btn-row">
          <button className="btn" onClick={() => setCreating("manual")}>
            <Pencil size={15} /> Write my own
          </button>
          <button className="btn primary" onClick={() => setCreating("ai")}>
            <Sparkles size={15} /> Draft with AI
          </button>
        </div>
      </header>

      <div className="btn-row" style={{ marginBottom: 18 }}>
        <CourseSelect all value={courseId} onChange={(id) => setSearch(id ? { course: String(id) } : {}, { replace: true })} />
      </div>

      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} retry={refetch} />
      ) : !data?.length ? (
        <div className="empty">
          <strong>No revision notes yet.</strong>
          <span>Draft notes for the topic you're revising next, or write your own.</span>
        </div>
      ) : (
        <div className="list">
          {data.map((n) => (
            <Link key={n.id} to={`/notes/${n.id}`} className="list-item" data-color={n.course.color}>
              <span className="course-dot" />
              <div className="grow">
                <div className="title">{n.title}</div>
                <div className="sub">
                  {CURRICULUM_LABEL[n.course.curriculum]} {n.course.name}
                  {n.course.code && ` ${n.course.code}`}
                  {n.chapter && n.topic && ` · ${n.chapter.title}`}
                  {` · ${originText(n)} · ${relativeTime(n.updatedAt)}`}
                </div>
              </div>
              {n.grounding === "materials" && <span className="tag">From your materials</span>}
              {n.cardCount > 0 && (
                <span className="tag">
                  <Layers size={11} /> {n.cardCount}
                </span>
              )}
            </Link>
          ))}
        </div>
      )}
      {creating && <NewNoteDialog mode={creating} onClose={() => setCreating(null)} defaultCourseId={courseId} />}
    </div>
  );
}

// ---------------------------------------------------------------- new note

function NewNoteDialog({ mode, onClose, defaultCourseId }: { mode: "ai" | "manual"; onClose: () => void; defaultCourseId: number }) {
  const { data: courses } = useCourses();
  const [courseId, setCourseId] = useState(defaultCourseId);
  const cid = courseId || courses?.[0]?.id || 0;
  const { data: course } = useCourse(cid);
  const [chapterId, setChapterId] = useState(0);
  const [topicId, setTopicId] = useState(0);
  const [focus, setFocus] = useState("");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [consent, setConsent] = useState<Consent>(null);
  const draft = useDraftNote();
  const create = useCreateNote();
  const navigate = useNavigate();
  const toast = useToast();
  const model = useDefaultModelLabel();
  const chapter = course?.chapters.find((c) => c.id === chapterId);
  const topic = chapter?.topics.find((t) => t.id === topicId);
  const shownTitle = titleTouched ? title : (topic?.title ?? chapter?.title ?? "");

  const place = { courseId: cid, chapterId: chapterId || null, topicId: topicId || null };
  const run = () => {
    if (mode === "ai") {
      draft.mutate(
        { ...place, focus },
        {
          onSuccess: (n) => {
            onClose();
            navigate(`/notes/${n.id}`);
          },
          onError: (e) => {
            if (e instanceof ConsentRequiredError) setConsent({ info: e.info.consentRequired, retry: run });
            else toast(errorMessage(e), "error");
          },
        },
      );
    } else if (shownTitle.trim()) {
      create.mutate(
        { ...place, title: shownTitle.trim(), content: "" },
        {
          onSuccess: (n) => {
            onClose();
            navigate(`/notes/${n.id}?edit=1`);
          },
          onError: (e) => toast(errorMessage(e), "error"),
        },
      );
    }
  };
  const busy = draft.isPending || create.isPending;
  const canRun = mode === "ai" ? !!chapterId && model.ready : !!shownTitle.trim();

  return (
    <>
      <Modal
        open
        onClose={() => !busy && onClose()}
        title={mode === "ai" ? "Draft revision notes with AI" : "Write revision notes"}
        onSubmit={run}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!canRun || busy}>
              {busy ? <Spinner /> : mode === "ai" ? <Sparkles size={15} /> : <Plus size={15} />}
              {mode === "ai" ? (busy ? "Writing notes…" : "Draft notes") : "Create"}
            </button>
          </>
        }
      >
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
          <span>Chapter{mode === "manual" && " (optional)"}</span>
          <select
            className="select"
            value={chapterId}
            onChange={(e) => {
              setChapterId(Number(e.target.value));
              setTopicId(0);
            }}
          >
            <option value={0}>{mode === "ai" ? "Choose a chapter…" : "None"}</option>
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
        {course && course.chapters.length === 0 && (
          <p className="faint" style={{ fontSize: 13 }}>
            This course has no chapters yet. Add them on the <Link to={`/courses/${course.id}`}>course page</Link>.
          </p>
        )}
        {mode === "ai" ? (
          <>
            <label className="field">
              <span>Anything to focus on? (optional)</span>
              <input
                className="input"
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="e.g. derivations, units, graph shapes"
                maxLength={300}
              />
            </label>
            <div className="data-flow">
              {model.label && model.ready ? (
                <>
                  <p>
                    Sends to <b>{model.label}</b>: the course, chapter and topic names; short excerpts from this course's materials
                    (and any you linked to it) that match the topic; your focus; open mistakes on the topic.
                  </p>
                  <p className="faint">Your own topic notes and whole files are not sent. Nothing is saved unless the draft succeeds.</p>
                </>
              ) : (
                <p>No AI model is ready. Continue with ChatGPT in Settings → AI tutor, or write your own notes.</p>
              )}
            </div>
          </>
        ) : (
          <label className="field">
            <span>Title</span>
            <input
              className="input"
              value={shownTitle}
              onChange={(e) => {
                setTitleTouched(true);
                setTitle(e.target.value);
              }}
              maxLength={160}
            />
          </label>
        )}
      </Modal>
      <ConsentGate consent={consent} setConsent={setConsent} />
    </>
  );
}

// ---------------------------------------------------------------- one note

export function NotePage() {
  const id = Number(useParams().id);
  const [search, setSearch] = useSearchParams();
  const { data: note, isLoading, error, refetch } = useNote(id);
  const [editing, setEditing] = useState(search.get("edit") === "1");
  const [making, setMaking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const del = useDeleteNote();
  const navigate = useNavigate();

  if (isLoading) return <Loading />;
  if (error || !note) return <ErrorState error={error} retry={refetch} />;
  const stopEditing = () => {
    setEditing(false);
    if (search.has("edit")) setSearch({}, { replace: true });
  };

  return (
    <div className="page narrow note-page" data-color={note.course.color}>
      <header className="page-head">
        <div>
          <span className="eyebrow">
            <Link to={`/notes?course=${note.course.id}`}>
              {CURRICULUM_LABEL[note.course.curriculum]} {note.course.name}
              {note.course.code && ` ${note.course.code}`}
            </Link>
            {note.chapter && note.topic && ` · ${note.chapter.title}`}
          </span>
          <h1>{note.title}</h1>
          <p className="faint" style={{ fontSize: 13 }}>
            {originText(note)}
            {note.origin === "ai" && note.model && ` · ${note.model}`} · updated {relativeTime(note.updatedAt)}
            {note.topic && (
              <>
                {" · "}
                <Link to={`/topics/${note.topic.id}`}>topic page</Link>
              </>
            )}
          </p>
        </div>
        {!editing && (
          <div className="btn-row">
            <button className="btn" onClick={() => setEditing(true)}>
              <Pencil size={15} /> Edit
            </button>
            <button className="btn primary" onClick={() => setMaking(true)} disabled={!note.content.trim()}>
              <Layers size={15} /> Make flashcards
            </button>
            <button className="btn ghost icon" aria-label="Delete notes" onClick={() => setDeleting(true)}>
              <Trash2 size={15} />
            </button>
          </div>
        )}
      </header>

      {editing ? (
        <NoteEditor note={note} onDone={stopEditing} />
      ) : (
        <article className="panel panel-pad note-body">
          {note.content.trim() ? (
            <Markdown source={withCitationLinks(note.content, note.sources)} />
          ) : (
            <p className="faint">Empty. Press Edit to write your notes.</p>
          )}
          <NoteSources note={note} />
        </article>
      )}

      <NoteCards noteId={note.id} />

      {making && <MakeCardsDialog note={note} onClose={() => setMaking(false)} />}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete these notes?"
        body={`“${note.title}” will be deleted.${
          note.cardCount ? ` Its ${note.cardCount} flashcard${note.cardCount > 1 ? "s stay" : " stays"} in your deck.` : ""
        }`}
        confirmLabel="Delete notes"
        onConfirm={() => del.mutate(note.id, { onSuccess: () => navigate(`/notes?course=${note.course.id}`) })}
      />
    </div>
  );
}

function NoteSources({ note }: { note: RevisionNote }) {
  if (note.origin !== "ai") return null;
  const cited = note.sources.filter((s) => note.cited.includes(s.n));
  return (
    <div className={clsx("grounding", note.grounding)}>
      {cited.length ? (
        <>
          <div className="grounding-label">From your materials</div>
          <ul>
            {cited.map((s) => (
              <li key={s.n}>
                <Link to={`/library/${s.documentId}?page=${s.page}`}>
                  <span className="cite-chip">S{s.n}</span> {s.title}
                  {s.section && <span className="faint"> · {s.section}</span>}
                        {(s.pageLabel || s.pageCount > 1) && <span className="faint"> · page {s.pageLabel || s.page}</span>}
                  {s.fromCourse && (
                    <span className="tag" style={{ marginLeft: 6 }}>
                      {CURRICULUM_LABEL[s.fromCourse.curriculum]} {s.fromCourse.name}
                    </span>
                  )}
                  {s.machineRead && <span className="faint"> · machine-read, check the page</span>}
                        {s.approxMath && <span className="faint"> · maths approximate, check the page</span>}
                </Link>
              </li>
            ))}
          </ul>
          <div className="grounding-note">Anything without an [S] mark is the AI's general knowledge, not your materials. Check it.</div>
        </>
      ) : (
        <div className="grounding-label">General knowledge, not from your materials. Check it against your own notes.</div>
      )}
    </div>
  );
}

function NoteEditor({ note, onDone }: { note: RevisionNote; onDone: () => void }) {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const update = useUpdateNote();
  const toast = useToast();
  const dirty = title !== note.title || content !== note.content;
  return (
    <form
      className="panel panel-pad note-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        update.mutate(
          { id: note.id, title: title.trim(), content },
          {
            onSuccess: () => {
              toast("Notes saved");
              onDone();
            },
            onError: (er) => toast(errorMessage(er), "error"),
          },
        );
      }}
    >
      <label className="field">
        <span>Title</span>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
      </label>
      <label className="field">
        <span>Notes: Markdown, $x^2$ for maths. Lines like “- **Term**: meaning”, and “- Q: …” followed by “- A: …”, become flashcards.</span>
        <textarea className="textarea mono" rows={22} value={content} onChange={(e) => setContent(e.target.value)} autoFocus />
      </label>
      {note.origin === "ai" && (
        <p className="faint" style={{ fontSize: 13 }}>
          [S1]-style marks link to your materials. Delete a mark if you change what that sentence says.
        </p>
      )}
      <div className="btn-row" style={{ justifyContent: "flex-end" }}>
        <button type="button" className="btn ghost" onClick={() => (!dirty || window.confirm("Discard your changes?")) && onDone()}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!dirty || !title.trim() || update.isPending}>
          Save
        </button>
      </div>
    </form>
  );
}

function NoteCards({ noteId }: { noteId: number }) {
  const { data } = useFlashcards({ noteId });
  if (!data?.length) return null;
  const due = data.filter((c) => c.isDue).length;
  return (
    <section className="note-cards">
      <div className="note-cards-head">
        <h2>
          <Layers size={16} /> Flashcards from these notes ({data.length})
        </h2>
        <Link className="btn small" to={`/cards?review=${data[0]!.course.id}`}>
          {due ? `Review ${due} due` : "Open deck"}
        </Link>
      </div>
      <ul className="card-mini-list">
        {data.map((c) => (
          <li key={c.id} className={clsx(c.suspended && "faint")}>
            <Markdown source={c.front} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------- make cards

function MakeCardsDialog({ note, onClose }: { note: RevisionNote; onClose: () => void }) {
  const suggest = useSuggestCards();
  const save = useCreateCards();
  const toast = useToast();
  const model = useDefaultModelLabel();
  const [cards, setCards] = useState<(CardSuggestion & { keep: boolean })[] | null>(null);
  const [via, setVia] = useState<"local" | "ai" | null>(null);
  const [consent, setConsent] = useState<Consent>(null);

  const run = (ai: boolean) =>
    suggest.mutate(
      { noteId: note.id, ai },
      {
        onSuccess: (r) => {
          setVia(r.via);
          setCards(r.cards.map((c) => ({ ...c, keep: true })));
        },
        onError: (e) => {
          if (e instanceof ConsentRequiredError) setConsent({ info: e.info.consentRequired, retry: () => run(ai) });
          else toast(errorMessage(e), "error");
        },
      },
    );
  // Start with the on-device suggestions (no AI, nothing leaves the Mac).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => run(false), []);

  const kept = cards?.filter((c) => c.keep && c.front.trim() && c.back.trim()) ?? [];
  const set = (i: number, patch: Partial<CardSuggestion & { keep: boolean }>) =>
    setCards((cs) => cs!.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  return (
    <>
      <Modal
        open
        onClose={onClose}
        wide
        title="Make flashcards"
        description={
          via === "ai"
            ? `Suggested by ${model.label ?? "AI"} from these notes. Check each one: keep, edit or untick.`
            : "Found in your notes on this Mac (definitions and Q/A lines). Keep, edit or untick each one."
        }
        onSubmit={() => {
          if (!kept.length) return;
          save.mutate(
            {
              courseId: note.course.id,
              chapterId: note.chapter?.id ?? null,
              topicId: note.topic?.id ?? null,
              noteId: note.id,
              origin: via === "ai" ? "ai" : "notes",
              cards: kept.map(({ front, back }) => ({ front: front.trim(), back: back.trim() })),
            },
            {
              onSuccess: (r) => {
                toast(`${r.length} flashcard${r.length > 1 ? "s" : ""} added, due today`);
                onClose();
              },
              onError: (e) => toast(errorMessage(e), "error"),
            },
          );
        }}
        footer={
          <>
            <button
              type="button"
              className="btn ghost"
              onClick={() => run(true)}
              disabled={suggest.isPending || !model.ready}
              title={model.ready ? `Sends this note's text to ${model.label}` : "No AI model is ready"}
            >
              {suggest.isPending ? <Spinner /> : <Sparkles size={15} />} {via === "ai" ? "Suggest again with AI" : "Suggest with AI"}
            </button>
            <span className="grow" />
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!kept.length || save.isPending}>
              Save {kept.length || ""} card{kept.length === 1 ? "" : "s"}
            </button>
          </>
        }
      >
        {!cards ? (
          <Loading />
        ) : !cards.length ? (
          <div className="empty">
            <strong>No cards found in these notes.</strong>
            <span>Lines like “**Term**: meaning”, or “Q: …” followed by “A: …”, become cards. Or suggest some with AI.</span>
          </div>
        ) : (
          <ul className="suggest-list">
            {cards.map((c, i) => (
              <li key={i} className={clsx(!c.keep && "off")}>
                <input type="checkbox" checked={c.keep} onChange={(e) => set(i, { keep: e.target.checked })} aria-label={`Keep card ${i + 1}`} />
                <div className="grow">
                  <input className="input" value={c.front} onChange={(e) => set(i, { front: e.target.value })} aria-label="Front" />
                  <textarea className="textarea" rows={2} value={c.back} onChange={(e) => set(i, { back: e.target.value })} aria-label="Back" />
                </div>
              </li>
            ))}
          </ul>
        )}
        {model.ready && via !== "ai" && cards && (
          <p className="faint" style={{ fontSize: 13 }}>
            “Suggest with AI” sends this note's text to {model.label} and uses your plan's allowance.
          </p>
        )}
      </Modal>
      <ConsentGate consent={consent} setConsent={setConsent} />
    </>
  );
}
