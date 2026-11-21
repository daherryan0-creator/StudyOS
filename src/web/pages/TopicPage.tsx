import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  ExternalLink,
  Link2,
  MessageSquareText,
  Pause,
  Play,
  Plus,
  RotateCcw,
  StickyNote,
  Trash2,
  Video,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import type { TopicDetail } from "@shared/api";
import {
  CURRICULUM_LABEL,
  RESOURCE_KINDS,
  TOPIC_STATUSES,
  TOPIC_STATUS_LABEL,
  type ResourceKind,
} from "@shared/domain";
import { Markdown } from "../components/Markdown";
import { SessionDialog } from "../components/dialogs";
import { ErrorState, Loading, StatusGlyph, errorMessage, useToast } from "../components/ui";
import {
  queryClient,
  useCreateResource,
  useDeleteResource,
  useDeleteSession,
  useTopic,
  useUpdateTopic,
} from "../lib/api";
import { daysLeftLabel, formatDate, minutesLabel, relativeTime } from "../lib/format";

type Mode = "write" | "split" | "read";

const NOTES_PLACEHOLDER = `# Key ideas

Write in Markdown. Maths uses LaTeX:

Inline: $\\frac{d}{dx}\\sin x = \\cos x$

Display:
$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$

- Common mistake: forgetting the constant of integration
`;

export function TopicPage() {
  const id = Number(useParams().id);
  const { data: topic, isLoading, error, refetch } = useTopic(id);
  if (isLoading) return <Loading />;
  if (error || !topic) return <ErrorState error={error ?? new Error("Topic not found")} retry={refetch} />;
  // Keyed so all local editor state resets when moving between topics.
  return <TopicView key={topic.id} topic={topic} />;
}

function TopicView({ topic }: { topic: TopicDetail }) {
  const toast = useToast();
  const update = useUpdateTopic();
  const [logOpen, setLogOpen] = useState<{ minutes?: number } | null>(null);
  const [mode, setMode] = useState<Mode>(() => {
    try {
      return (localStorage.getItem("studyos.notesMode") as Mode) || (topic.notes ? "read" : "split");
    } catch {
      return "split";
    }
  });
  const setModePersist = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem("studyos.notesMode", m);
    } catch {
      /* ignore */
    }
  };

  // ---- notes autosave
  const [notes, setNotes] = useState(topic.notes);
  const savedRef = useRef(topic.notes);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  // The mutation object changes identity every render; keep it in a ref so
  // `save` (and the debounce effect below) stay stable.
  const mutateRef = useRef(update.mutate);
  mutateRef.current = update.mutate;
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving">("saved");
  const save = useCallback(
    (value: string) => {
      if (value === savedRef.current) return;
      setSaveState("saving");
      mutateRef.current(
        { id: topic.id, notes: value, silent: true },
        {
          onSuccess: () => {
            savedRef.current = value;
            setSaveState(notesRef.current === value ? "saved" : "dirty");
          },
          onError: (e) => {
            setSaveState("dirty");
            toast(`Notes not saved: ${errorMessage(e)}`, "error");
          },
        },
      );
    },
    [topic.id, toast],
  );
  useEffect(() => {
    if (notes === savedRef.current) return;
    setSaveState("dirty");
    const t = setTimeout(() => save(notes), 700);
    return () => clearTimeout(t);
  }, [notes, save]);
  useEffect(() => {
    const flush = () => {
      const value = notesRef.current;
      if (value === savedRef.current) return;
      savedRef.current = value;
      // keepalive lets the request finish even if the tab is closing.
      void fetch(`/api/topics/${topic.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: value }),
        keepalive: true,
      }).then(() => queryClient.invalidateQueries({ queryKey: ["topic", topic.id] }));
      queryClient.setQueryData<TopicDetail>(["topic", topic.id], (old) => (old ? { ...old, notes: value } : old));
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [topic.id]);

  const onEditorKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "s") {
      e.preventDefault();
      save(notes);
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: end } = el;
      const next = notes.slice(0, s) + "  " + notes.slice(end);
      setNotes(next);
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
  };

  const editor = (
    <textarea
      className="notes-editor"
      value={notes}
      onChange={(e) => setNotes(e.target.value)}
      onKeyDown={onEditorKey}
      placeholder={NOTES_PLACEHOLDER}
      spellCheck
      aria-label="Topic notes (Markdown with LaTeX)"
    />
  );
  const preview = (
    <div className="notes-preview">
      {notes.trim() ? (
        <Markdown source={notes} />
      ) : (
        <p className="faint" style={{ fontSize: 14 }}>
          Nothing written yet. Switch to <b>Write</b> to start your notes.
        </p>
      )}
    </div>
  );

  return (
    <div className="page" data-color={topic.course.color}>
      <div className="crumbs">
        <span>{CURRICULUM_LABEL[topic.course.curriculum]}</span>
        <ChevronRight size={13} />
        <Link to={`/courses/${topic.course.id}`}>
          {topic.course.name}
          {topic.course.code && ` ${topic.course.code}`}
        </Link>
        <ChevronRight size={13} />
        <span>{topic.chapter.title}</span>
      </div>
      <div className="page-head" style={{ marginBottom: 22 }}>
        <div style={{ minWidth: 0 }}>
          <h1 className="topic-title">{topic.title}</h1>
          {topic.paper && (
            <p className="btn-row" style={{ marginTop: 10, gap: 8 }}>
              <span className={`paper-chip ${topic.paper.status}`}>
                {topic.paper.code} · {topic.paper.short}
              </span>
              {!topic.active && (
                <span className="tag">
                  {topic.paper.status === "completed"
                    ? "Paper completed · kept for reference, not counted as active revision"
                    : "Not sitting this paper · reference only"}
                </span>
              )}
            </p>
          )}
          <p className="lede" style={{ fontSize: 14 }}>
            {topic.lastStudiedAt ? `Last studied ${relativeTime(topic.lastStudiedAt)}` : "Not studied yet"}
            {topic.exams.filter((e) => e.daysLeft >= 0).length > 0 &&
              ` · On ${topic.exams
                .filter((e) => e.daysLeft >= 0)
                .map((e) => `${e.title} (${daysLeftLabel(e.daysLeft)})`)
                .join(", ")}`}
          </p>
        </div>
        <div className="btn-row">
          <Link className="btn" to={`/tutor/new?courseId=${topic.course.id}&topicId=${topic.id}&mode=explain`}>
            <MessageSquareText size={15} /> Ask about this topic
          </Link>
          <Link className="btn ghost" to={`/tutor/new?courseId=${topic.course.id}&topicId=${topic.id}&mode=practice`}>
            Practise
          </Link>
          {topic.prevTopicId && (
            <Link to={`/topics/${topic.prevTopicId}`} className="btn ghost icon" aria-label="Previous topic">
              <ArrowLeft size={16} />
            </Link>
          )}
          {topic.nextTopicId && (
            <Link to={`/topics/${topic.nextTopicId}`} className="btn ghost icon" aria-label="Next topic">
              <ArrowRight size={16} />
            </Link>
          )}
        </div>
      </div>

      <div className="topic-layout">
        <div className="notes-panel">
          <div className="notes-bar">
            <div className="segmented" role="group" aria-label="Notes view">
              {(["write", "split", "read"] as Mode[]).map((m) => (
                <button key={m} aria-pressed={mode === m} onClick={() => setModePersist(m)}>
                  {m === "write" ? "Write" : m === "split" ? "Split" : "Read"}
                </button>
              ))}
            </div>
            <span className={saveState === "saved" ? "save-state" : "save-state dirty"}>
              <span className="dot" />
              {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Unsaved"}
            </span>
          </div>
          {mode === "write" && editor}
          {mode === "read" && preview}
          {mode === "split" && (
            <div className="notes-split">
              {editor}
              {preview}
            </div>
          )}
        </div>

        <aside>
          <div className="side-card">
            <h3>Where you stand</h3>
            <div className="status-picker" role="group" aria-label="Topic status">
              {TOPIC_STATUSES.map((s) => (
                <button
                  key={s}
                  data-status={s}
                  aria-pressed={topic.status === s}
                  onClick={() => topic.status !== s && update.mutate({ id: topic.id, status: s })}
                >
                  <StatusGlyph status={s} size={20} />
                  {TOPIC_STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </div>

          <FocusTimer onFinish={(minutes) => setLogOpen({ minutes })} onLog={() => setLogOpen({})} />

          <Resources topic={topic} />

          <div className="side-card">
            <h3>Sessions</h3>
            <SessionList topic={topic} />
          </div>
        </aside>
      </div>

      <SessionDialog
        open={logOpen !== null}
        onClose={() => setLogOpen(null)}
        defaults={{ courseId: topic.course.id, topicId: topic.id, minutes: logOpen?.minutes }}
      />
    </div>
  );
}

function FocusTimer({ onFinish, onLog }: { onFinish: (minutes: number) => void; onLog: () => void }) {
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0); // ms banked before current run
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(i);
  }, [running]);
  const total = elapsed + (running && startedAt ? Date.now() - startedAt : 0);
  const mm = Math.floor(total / 60000);
  const ss = Math.floor((total % 60000) / 1000);
  const toggle = () => {
    if (running) {
      setElapsed(total);
      setStartedAt(null);
      setRunning(false);
    } else {
      setStartedAt(Date.now());
      setRunning(true);
    }
  };
  const reset = () => {
    setRunning(false);
    setElapsed(0);
    setStartedAt(null);
  };
  return (
    <div className="side-card">
      <h3>
        Focus timer
        <button className="btn ghost small" onClick={onLog}>
          Log manually
        </button>
      </h3>
      <div className={running ? "timer running" : "timer"}>
        <span className="clock" aria-live="off">
          {String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}
        </span>
        <div className="btn-row">
          <button className="btn icon" onClick={toggle} aria-label={running ? "Pause" : "Start"}>
            {running ? <Pause size={15} /> : <Play size={15} />}
          </button>
          {total > 0 && (
            <button className="btn ghost icon" onClick={reset} aria-label="Reset timer">
              <RotateCcw size={15} />
            </button>
          )}
        </div>
      </div>
      {total >= 60_000 && (
        <button
          className="btn primary small"
          style={{ marginTop: 12, width: "100%" }}
          onClick={() => {
            onFinish(Math.max(1, Math.round(total / 60000)));
            reset();
          }}
        >
          Finish & log {Math.max(1, Math.round(total / 60000))} min
        </button>
      )}
    </div>
  );
}

const KIND_ICON: Record<ResourceKind, typeof Link2> = {
  link: Link2,
  book: BookOpen,
  video: Video,
  note: StickyNote,
};

function Resources({ topic }: { topic: TopicDetail }) {
  const toast = useToast();
  const create = useCreateResource();
  const del = useDeleteResource();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ kind: "link" as ResourceKind, title: "", url: "", note: "" });
  return (
    <div className="side-card">
      <h3>
        Resources
        {!adding && (
          <button className="btn ghost small" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add
          </button>
        )}
      </h3>
      {topic.resources.length === 0 && !adding && (
        <p className="faint" style={{ fontSize: 13 }}>
          Links to videos, textbook pages or websites for this topic.
        </p>
      )}
      <div className="list">
        {topic.resources.map((r) => {
          const Icon = KIND_ICON[r.kind];
          return (
            <div key={r.id} className="list-item" style={{ padding: "7px 0" }}>
              <Icon size={14} className="faint" />
              <div className="grow">
                {r.url ? (
                  <a className="title" href={r.url} target="_blank" rel="noopener noreferrer" style={{ display: "block" }}>
                    {r.title} <ExternalLink size={11} className="faint" />
                  </a>
                ) : (
                  <div className="title">{r.title}</div>
                )}
                {r.note && <div className="sub">{r.note}</div>}
              </div>
              <button className="btn ghost icon small" aria-label={`Remove ${r.title}`} onClick={() => del.mutate(r.id)}>
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>
      {adding && (
        <form
          style={{ display: "grid", gap: 8, marginTop: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { topicId: topic.id, ...f },
              {
                onSuccess: () => {
                  setF({ kind: "link", title: "", url: "", note: "" });
                  setAdding(false);
                },
                onError: (err) => toast(errorMessage(err), "error"),
              },
            );
          }}
        >
          <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ResourceKind })} aria-label="Resource type">
            {RESOURCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k[0]!.toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
          <input className="input" placeholder="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required autoFocus aria-label="Resource title" />
          <input className="input" placeholder="https://… (optional)" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} aria-label="Resource URL" />
          <input className="input" placeholder="Note, e.g. textbook p. 112–118" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} aria-label="Resource note" />
          <div className="btn-row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost small" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button type="submit" className="btn primary small" disabled={!f.title.trim() || create.isPending}>
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function SessionList({ topic }: { topic: TopicDetail }) {
  const del = useDeleteSession();
  if (topic.sessions.length === 0)
    return (
      <p className="faint" style={{ fontSize: 13 }}>
        Use the timer or press <span className="kbd">L</span> to log time on this topic.
      </p>
    );
  const total = topic.sessions.reduce((s, x) => s + x.minutes, 0);
  return (
    <>
      <p className="faint" style={{ fontSize: 12.5, marginBottom: 4 }}>
        {minutesLabel(total)} across {topic.sessions.length} session{topic.sessions.length > 1 ? "s" : ""}
      </p>
      <div className="list">
        {topic.sessions.map((s) => (
          <div key={s.id} className="list-item" style={{ padding: "7px 0" }}>
            <div className="grow">
              <div className="title" style={{ fontSize: 13.5 }}>
                {minutesLabel(s.minutes)}
                <span className="faint"> · {formatDate(s.date, { day: "numeric", month: "short" })}</span>
              </div>
              {s.note && <div className="sub">{s.note}</div>}
            </div>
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
    </>
  );
}
