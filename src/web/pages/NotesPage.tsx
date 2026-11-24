/**
 * Revision notes: concise notes per topic or chapter, drafted by AI from the
 * student's own materials (with validated citations) or written by hand, always
 * editable. A note can be turned into flashcards.
 */
import clsx from "clsx";
import { FileDown, Layers, Pencil, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { CardSuggestion, ConsentRequired, RevisionNote } from "@shared/api";
import { CURRICULA, CURRICULUM_LABEL } from "@shared/domain";
import { Markdown, withCitationLinks } from "../components/Markdown";
import { NoteGuide, NoteReport, type SectionAction } from "../components/NoteGuide";
import { NOTE_MODES, NOTE_MODE_HINT, NOTE_MODE_LABEL, sectionPlainText, type NoteMode, type NoteSection } from "@shared/notes";
import { ConsentDialog } from "../components/materials";
import { ConfirmDialog, ErrorState, Loading, Modal, Spinner, errorMessage, useToast } from "../components/ui";
import {
  ConsentRequiredError,
  useAiStatus,
  useCourse,
  useCourses,
  useCheckNote,
  useCreateCards,
  useCreateConversation,
  useCreateMistake,
  useCreateNote,
  useDeleteNote,
  useDraftNote,
  useFlashcards,
  useNote,
  useNotePreview,
  useNoteSection,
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

function NewNoteDialog({
  mode,
  onClose,
  defaultCourseId,
  preset,
}: {
  mode: "ai" | "manual";
  onClose: () => void;
  defaultCourseId: number;
  preset?: { chapterId: number; topicId: number };
}) {
  const { data: courses } = useCourses();
  const [courseId, setCourseId] = useState(defaultCourseId);
  const cid = courseId || courses?.[0]?.id || 0;
  const { data: course } = useCourse(cid);
  const [chapterId, setChapterId] = useState(preset?.chapterId ?? 0);
  const [topicId, setTopicId] = useState(preset?.topicId ?? 0);
  const [focus, setFocus] = useState("");
  const [noteMode, setNoteMode] = useState<NoteMode>("full");
  const [exclude, setExclude] = useState<string[]>([]);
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
  const preview = useNotePreview(mode === "ai" && chapterId ? { ...place, focus, mode: noteMode, exclude } : null);
  const run = () => {
    if (mode === "ai") {
      draft.mutate(
        { ...place, focus, mode: noteMode, exclude },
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
            <fieldset className="mode-picker">
              <legend>Kind of notes</legend>
              {NOTE_MODES.map((m) => (
                <label key={m} className={clsx("mode-option", noteMode === m && "on")}>
                  <input type="radio" name="note-mode" value={m} checked={noteMode === m} onChange={() => setNoteMode(m)} />
                  <b>{NOTE_MODE_LABEL[m]}</b>
                  <span className="faint">{NOTE_MODE_HINT[m]}</span>
                </label>
              ))}
            </fieldset>
            {preview.data && (
              <div className="coverage-preview">
                <div className="coverage-head">
                  Built from {preview.data.sourceCount} pages of your materials: {preview.data.byKind.notebook} notebook, {preview.data.byKind.worksheet} worksheet/exercise,{" "}
                  {preview.data.byKind.textbook} textbook
                  {preview.data.exam && ` · scope of ${preview.data.exam.title} (${preview.data.exam.date})`}
                  {noteMode === "weakness" && ` · ${preview.data.mistakes} recorded mistake${preview.data.mistakes === 1 ? "" : "s"}`}
                </div>
                <ul>
                  {preview.data.coverage.map((c) => {
                    const manual = exclude.includes(c.title);
                    const gap = !c.excluded && c.textbook + c.notebook + c.worksheet === 0;
                    return (
                      <li key={c.title} className={clsx(c.excluded && "excluded")}>
                        <label>
                          <input
                            type="checkbox"
                            checked={!c.excluded}
                            disabled={c.excluded && !manual}
                            onChange={() => setExclude((xs) => (manual ? xs.filter((x) => x !== c.title) : [...xs, c.title]))}
                          />{" "}
                          {c.title}
                        </label>
                        <span className="faint">
                          {c.excluded
                            ? manual
                              ? " excluded by you"
                              : " not in your exam"
                            : ` · notebook ${c.notebook} · worksheets ${c.worksheet} · textbook ${c.textbook}`}
                          {gap && <b className="warn-text"> · nothing found</b>}
                          {!c.excluded && c.unverifiedPages.length > 0 && <span className="warn-text"> · pages {c.unverifiedPages.join(", ")} unverified</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <label className="field">
              <span>Anything to focus on? (optional)</span>
              <input
                className="input"
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="e.g. derivations, units, graph shapes · not 2.3"
                maxLength={300}
              />
            </label>
            <div className="data-flow">
              {model.label && model.ready ? (
                <>
                  <p>
                    Sends to <b>{model.label}</b>: the course and chapter names, the subsections and exam scope, the pages listed above from your
                    notebook, worksheets and verified textbook pages{noteMode === "weakness" ? ", your recorded mistakes in this chapter" : ""}, and your focus.
                  </p>
                  <p className="faint">Unverified textbook pages are never sent. Nothing is saved unless the draft succeeds, and your existing notes are kept.</p>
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
  const [cardsFor, setCardsFor] = useState<number | undefined>(undefined);
  const [busySection, setBusySection] = useState<number | null>(null);
  const [consent, setConsent] = useState<Consent>(null);
  const [redraft, setRedraft] = useState(false);
  const del = useDeleteNote();
  const sectionAi = useNoteSection();
  const check = useCheckNote();
  const createConv = useCreateConversation();
  const createMistake = useCreateMistake();
  const toast = useToast();
  const navigate = useNavigate();

  if (isLoading) return <Loading />;
  if (error || !note) return <ErrorState error={error} retry={refetch} />;
  const stopEditing = () => {
    setEditing(false);
    if (search.has("edit")) setSearch({}, { replace: true });
    if (note.origin === "ai" && note.chapter) check.mutate(note.id);
  };

  /** Study actions on one section: the tutor gets that section as context. */
  const onAction = (action: SectionAction, index: number, section: NoteSection) => {
    const text = sectionPlainText(section).slice(0, 3500);
    if (action === "more_detail" || action === "regenerate") {
      const run = () => {
        setBusySection(index);
        sectionAi.mutate(
          { id: note.id, index, action },
          {
            onSuccess: () => toast(action === "more_detail" ? "Section rewritten with more detail" : "Section regenerated"),
            onError: (e) => {
              if (e instanceof ConsentRequiredError) setConsent({ info: e.info.consentRequired, retry: run });
              else toast(errorMessage(e), "error");
            },
            onSettled: () => setBusySection(null),
          },
        );
      };
      run();
      return;
    }
    if (action === "flashcards") {
      setCardsFor(index);
      setMaking(true);
      return;
    }
    if (action === "revision") {
      createMistake.mutate(
        { courseId: note.course.id, topicId: note.topic?.id ?? null, summary: `Revise: ${section.title}`.slice(0, 300), detail: `From my notes “${note.title}”:\n\n${text}`.slice(0, 5000) },
        { onSuccess: () => toast("Added to your revision list (Mistakes → open)"), onError: (e) => toast(errorMessage(e), "error") },
      );
      return;
    }
    const ask: Record<"explain" | "quiz" | "practice" | "confused", { mode: "explain" | "review" | "practice"; prompt: string }> = {
      explain: { mode: "explain", prompt: "Explain this part of my revision notes further: go deeper into why it works, connect it to the rest of the chapter, and give one more worked example." },
      confused: {
        mode: "explain",
        prompt: "I don't understand this part of my revision notes. Teach it to me from scratch in small steps, using a different explanation from the notes, and check my understanding with one short question at a time.",
      },
      quiz: { mode: "review", prompt: "Quiz me on this part of my revision notes: ask one question at a time, wait for my answer, mark it, then ask the next. Mix definitions, formulas and short problems." },
      practice: { mode: "practice", prompt: "Give me one exam-style practice question on this part of my revision notes. Don't show the solution until I answer or ask for it." },
    };
    const a = ask[action];
    createConv.mutate(
      { courseId: note.course.id, chapterId: note.chapter?.id ?? null, topicId: note.topic?.id ?? null, mode: a.mode, title: `${note.title} · ${section.title}`.slice(0, 200) },
      {
        onSuccess: (c) => navigate(`/tutor/${c.id}?draft=${encodeURIComponent(`${a.prompt}\n\n<section title="${section.title.replace(/"/g, "'")}">\n${text}\n</section>`)}`),
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );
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
            <button className="btn" onClick={() => window.print()} disabled={!note.content.trim()} title="Print or save as PDF">
              <FileDown size={15} /> Export PDF
            </button>
            <button
              className="btn primary"
              onClick={() => {
                setCardsFor(undefined);
                setMaking(true);
              }}
              disabled={!note.content.trim()}
            >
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
          {note.origin === "ai" && note.mode === "legacy" && note.chapter && (
            <div className="legacy-banner no-print">
              <span>These notes were made with the earlier short format.</span>
              <button className="btn small" onClick={() => setRedraft(true)}>
                <RefreshCw size={14} /> Make an improved version
              </button>
            </div>
          )}
          {note.mode !== "legacy" && note.origin === "ai" && (
            <div className="mode-chip no-print">{NOTE_MODE_LABEL[note.mode as NoteMode] ?? note.mode}{note.focus && ` · ${note.focus}`}</div>
          )}
          <NoteReport note={note} onRecheck={() => check.mutate(note.id)} checking={check.isPending} />
          {note.content.trim() ? (
            <NoteGuide note={note} busySection={busySection} onAction={onAction} />
          ) : (
            <p className="faint">Empty. Press Edit to write your notes.</p>
          )}
          <NoteSources note={note} />
        </article>
      )}

      <NoteCards noteId={note.id} />

      {making && <MakeCardsDialog note={note} section={cardsFor} onClose={() => setMaking(false)} />}
      {redraft && note.chapter && (
        <NewNoteDialog
          mode="ai"
          defaultCourseId={note.course.id}
          preset={{ chapterId: note.chapter.id, topicId: note.topic?.id ?? 0 }}
          onClose={() => setRedraft(false)}
        />
      )}
      {consent && <ConsentGate consent={consent} setConsent={setConsent} />}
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

function MakeCardsDialog({ note, section, onClose }: { note: RevisionNote; section?: number; onClose: () => void }) {
  const suggest = useSuggestCards();
  const save = useCreateCards();
  const toast = useToast();
  const model = useDefaultModelLabel();
  const [cards, setCards] = useState<(CardSuggestion & { keep: boolean })[] | null>(null);
  const [via, setVia] = useState<"local" | "ai" | null>(null);
  const [consent, setConsent] = useState<Consent>(null);

  const run = (ai: boolean) =>
    suggest.mutate(
      { noteId: note.id, section, ai },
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
