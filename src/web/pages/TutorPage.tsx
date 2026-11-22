import clsx from "clsx";
import {
  BookOpenCheck,
  Globe,
  ImagePlus,
  Lock,
  MessageSquarePlus,
  MoreHorizontal,
  NotebookPen,
  RotateCcw,
  Send,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatMessage, ConsentRequired, Conversation, RetrievedSource } from "@shared/api";
import {
  CURRICULA,
  CURRICULUM_LABEL,
  TUTOR_MODES,
  TUTOR_MODE_HINT,
  TUTOR_MODE_LABEL,
  type TutorMode,
} from "@shared/domain";
import { Markdown, withCitationLinks } from "../components/Markdown";
import { SolvePanel } from "../components/SolvePanel";
import { checkMessage, hintMessage, type HintLevel } from "@shared/solve";
import { ConsentDialog } from "../components/materials";
import { CurriculumBadge, ErrorState, Loading, Menu, Modal, Spinner, errorMessage, useToast } from "../components/ui";
import {
  ConsentRequiredError,
  streamTutorReply,
  uploadDocuments,
  useAiStatus,
  useConversation,
  useSolveForConversation,
  useConversations,
  useCourses,
  useCreateConversation,
  useCreateMistake,
  useDeleteConversation,
  useUpdateConversation,
} from "../lib/api";
import { relativeTime } from "../lib/format";
import { formatUsd } from "@shared/models";
import type { ModelInfo } from "@shared/api";

function modelOptionLabel(m: ModelInfo, defaultId: string) {
  const plan = m.provider === "chatgpt";
  const price = plan ? " · ChatGPT plan" : m.price ? " · $" + m.price.input + "/$" + m.price.output : " · free";
  return (plan ? "ChatGPT · " : "") + m.label + (m.id === defaultId ? " (default)" : "") + price + (m.available ? "" : " · not connected");
}
function usageShort(m: ChatMessage) {
  const input = m.inputTokens + m.cacheReadTokens + m.cacheWriteTokens;
  const cost = m.provider === "chatgpt" ? "ChatGPT plan" : m.provider === "ollama" ? "free" : formatUsd(m.costUsd);
  return input.toLocaleString() + " in / " + m.outputTokens.toLocaleString() + " out · " + cost;
}
function usageTitle(m: ChatMessage) {
  return (
    m.inputTokens.toLocaleString() + " input, " + m.cacheReadTokens.toLocaleString() + " cached, " +
    m.cacheWriteTokens.toLocaleString() + " cache-write, " + m.outputTokens.toLocaleString() + " output tokens (incl. reasoning)"
  );
}

// ------------------------------------------------------------------- helpers

const stripMistakeTags = (s: string) => s.replace(/<mistake[\s\S]*?(<\/mistake>|$)/g, "").trimEnd();

/** Turn [S1] markers into citation-chip links to the exact document page. */
// ---------------------------------------------------------------------- page

export function TutorPage() {
  const params = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const id = params.id && params.id !== "new" ? Number(params.id) : NaN;
  const [courseFilter, setCourseFilter] = useState(0);
  const { data: list } = useConversations(courseFilter || undefined);
  const create = useCreateConversation();
  const toast = useToast();

  // /tutor/new?courseId=…&topicId=…&mode=… creates a conversation and opens it.
  const creating = useRef(false);
  useEffect(() => {
    if (params.id !== "new" || creating.current) return;
    const courseId = Number(search.get("courseId"));
    if (!courseId) return;
    creating.current = true;
    create.mutate(
      {
        courseId,
        topicId: Number(search.get("topicId")) || null,
        chapterId: Number(search.get("chapterId")) || null,
        mode: (search.get("mode") as TutorMode) || "explain",
      },
      {
        onSuccess: (c) => navigate(`/tutor/${c.id}${search.get("draft") ? `?draft=${encodeURIComponent(search.get("draft")!)}` : ""}`, { replace: true }),
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id]);

  return (
    <div className="tutor-shell">
      <aside className="tutor-list">
        <NewConversation />
        <select
          className="select"
          value={courseFilter}
          onChange={(e) => setCourseFilter(Number(e.target.value))}
          aria-label="Filter conversations by course"
          style={{ marginTop: 12 }}
        >
          <option value={0}>All courses</option>
          <CourseOptions />
        </select>
        <div className="conv-list">
          {!list?.length && <p className="faint" style={{ fontSize: 13, padding: "10px 4px" }}>No conversations yet.</p>}
          {list?.map((c) => (
            <Link key={c.id} to={`/tutor/${c.id}`} className={clsx("conv-item", c.id === id && "active")} data-color={c.course.color}>
              <span className="course-dot" />
              <span className="grow">
                <span className="title">{c.title}</span>
                <span className="sub">
                  {c.course.name}
                  {c.course.code && ` ${c.course.code}`} · {TUTOR_MODE_LABEL[c.mode]} · {relativeTime(c.updatedAt)}
                  {c.costUsd > 0 && " · " + formatUsd(c.costUsd)}
                </span>
              </span>
            </Link>
          ))}
        </div>
      </aside>
      <section className="tutor-main">
        {Number.isFinite(id) ? (
          <>
            {search.get("plan") && (
              <Link to={`/revise/${search.get("plan")}`} className="plan-back">
                ← Back to your Exam Tomorrow plan (rate this block there when you're done)
              </Link>
            )}
            <ChatView key={id} id={id} initialDraft={search.get("draft") ?? ""} />
          </>
        ) : params.id === "new" ? (
          <Loading />
        ) : (
          <TutorWelcome />
        )}
      </section>
    </div>
  );
}

function CourseOptions() {
  const { data: courses } = useCourses();
  return (
    <>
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
    </>
  );
}

function NewConversation() {
  const { data: courses } = useCourses();
  const create = useCreateConversation();
  const navigate = useNavigate();
  const toast = useToast();
  const [courseId, setCourseId] = useState(0);
  const [mode, setMode] = useState<TutorMode>("explain");
  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses.find((c) => c.curriculum === "cambridge")?.id ?? courses[0]!.id);
  }, [courses, courseId]);
  return (
    <form
      className="new-conv"
      onSubmit={(e) => {
        e.preventDefault();
        if (!courseId) return;
        create.mutate(
          { courseId, mode },
          { onSuccess: (c) => navigate(`/tutor/${c.id}`), onError: (er) => toast(errorMessage(er), "error") },
        );
      }}
    >
      <div className="eyebrow">New conversation</div>
      <select className="select" value={courseId} onChange={(e) => setCourseId(Number(e.target.value))} aria-label="Course">
        <CourseOptions />
      </select>
      <select className="select" value={mode} onChange={(e) => setMode(e.target.value as TutorMode)} aria-label="Mode">
        {TUTOR_MODES.map((m) => (
          <option key={m} value={m}>
            {TUTOR_MODE_LABEL[m]}
          </option>
        ))}
      </select>
      <button className="btn primary" type="submit" disabled={!courseId || create.isPending}>
        <MessageSquarePlus size={15} /> Start
      </button>
    </form>
  );
}

function TutorWelcome() {
  const { data: ai } = useAiStatus();
  return (
    <div className="tutor-welcome">
      <span className="eyebrow">AI tutor</span>
      <h1 className="topic-title">Ask, practise, fix mistakes.</h1>
      <p className="lede muted" style={{ maxWidth: "60ch", marginTop: 10 }}>
        Start a conversation for one of your courses. The tutor knows whether it's SABIS or Cambridge, which papers you're still sitting,
        and, if you allow it, uses your imported material with page references.
      </p>
      <div className="mode-cards">
        {TUTOR_MODES.map((m) => (
          <div key={m} className="mode-card">
            <h3>{TUTOR_MODE_LABEL[m]}</h3>
            <p>{TUTOR_MODE_HINT[m]}</p>
          </div>
        ))}
      </div>
      {ai?.localOnly && <SetupNotice />}
    </div>
  );
}

function SetupNotice() {
  return (
    <div className="empty" style={{ marginTop: 22 }}>
      <strong>Local-only mode: no AI model is connected.</strong>
      <span>
        Courses, materials, search, conversations and the mistake notebook all work. For tutor replies, use Continue
        with ChatGPT (your ChatGPT plan, no API key) or a free local model (Ollama). Nothing is sent anywhere until you
        connect one and approve it.
      </span>
      <Link to="/settings#ai" className="btn small">
        Set up the AI tutor
      </Link>
    </div>
  );
}

// ---------------------------------------------------------------------- chat

interface Pending {
  user: ChatMessage;
  text: string;
  sources: RetrievedSource[];
  provider: string;
  model: string;
}

function ChatView({ id, initialDraft }: { id: number; initialDraft: string }) {
  const { data: conv, isLoading, error, refetch } = useConversation(id);
  const { data: ai } = useAiStatus();
  const update = useUpdateConversation();
  const del = useDeleteConversation();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(initialDraft);
  const solve = useSolveForConversation(id).data ?? null;
  const [attachments, setAttachments] = useState<{ id: number; title: string; url: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [consent, setConsent] = useState<{ info: ConsentRequired["consentRequired"]; retry: () => void } | null>(null);
  const [mistakeFor, setMistakeFor] = useState<ChatMessage | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const currentModelId = conv?.model ?? ai?.defaultModel ?? null;
  const currentModel = ai?.models.find((m) => m.id === currentModelId);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [conv?.messages.length, pending?.text]);

  const send = async (content: string, opts: { revealSolution?: boolean; hintLevel?: HintLevel; check?: boolean } = {}) => {
    if (!conv || pending || !content.trim()) return;
    const imageIds = attachments.map((a) => a.id);
    const controller = new AbortController();
    abort.current = controller;
    try {
      await streamTutorReply(
        conv.id,
        {
          content,
          imageDocumentIds: imageIds.length ? imageIds : undefined,
          revealSolution: opts.revealSolution,
          hintLevel: opts.hintLevel,
          check: opts.check,
        },
        (ev) => {
          if (ev.type === "start") {
            setDraft("");
            setAttachments([]);
            setPending({ user: ev.userMessage, text: "", sources: ev.sources, provider: ev.provider, model: ev.model });
          } else if (ev.type === "delta") {
            setPending((p) => (p ? { ...p, text: p.text + ev.text } : p));
          } else if (ev.type === "done") {
            for (const m of ev.mistakes) toast(`Mistake notebook: ${m.summary}`);
          } else if (ev.type === "error") {
            toast(ev.error, "error");
          }
        },
        controller.signal,
      );
    } catch (e) {
      if (e instanceof ConsentRequiredError) {
        setConsent({ info: e.info.consentRequired, retry: () => void send(content, opts) });
      } else toast(errorMessage(e), "error");
    } finally {
      abort.current = null;
      await qc.invalidateQueries({ queryKey: ["conversation", id] });
      await qc.invalidateQueries({ queryKey: ["conversations"] });
      await qc.invalidateQueries({ queryKey: ["mistakes"] });
      await qc.invalidateQueries({ queryKey: ["solve-conv", id] });
      setPending(null);
    }
  };

  const attachFiles = async (files: File[]) => {
    if (!conv || !files.length) return;
    setUploading(true);
    try {
      const docs = await uploadDocuments(files, {
        courseId: conv.course.id,
        chapterId: conv.chapter?.id ?? null,
        kind: "question_image",
        source: "Attached in tutor chat",
      });
      setAttachments((a) => [...a, ...docs.map((d) => ({ id: d.id, title: d.title, url: d.fileUrl }))]);
      void qc.invalidateQueries({ queryKey: ["documents"] });
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setUploading(false);
    }
  };

  if (isLoading) return <Loading />;
  if (error || !conv) return <ErrorState error={error ?? new Error("Not found")} retry={refetch} />;

  const lastUser = [...conv.messages].reverse().find((m) => m.role === "user");
  const lastFailed = conv.messages.at(-1)?.status === "error";

  return (
    <div className="chat" data-color={conv.course.color}>
      <header className="chat-head">
        <div className="chat-title">
          <CurriculumBadge curriculum={conv.curriculum} />
          <Link to={`/courses/${conv.course.id}`} className="chat-course">
            {conv.course.name}
            {conv.course.code && <span className="faint mono"> {conv.course.code}</span>}
          </Link>
          {(conv.topic || conv.chapter) && <span className="faint">· {conv.topic?.title ?? conv.chapter?.title}</span>}
          <span className="chat-spacer" />
          {ai && (
            <label
              className={clsx("model-picker", currentModel?.provider === "ollama" && "local", currentModel && !currentModel.available && "off")}
              title="Switch model at any time. History, course context, materials and mistakes stay with this conversation."
            >
              {currentModel?.provider === "ollama" ? <Lock size={12} /> : <Globe size={12} />}
              <select
                value={currentModelId ?? ""}
                aria-label="AI model for this conversation"
                onChange={(e) => {
                  // Read the choice now: the controlled select resets until the refetch lands.
                  const chosen = e.target.value;
                  update.mutate(
                    { id: conv.id, model: chosen === ai.defaultModel ? null : chosen },
                    { onSuccess: () => toast(`Next replies use ${ai.models.find((m) => m.id === chosen)?.label}`) },
                  );
                }}
              >
                {ai.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelOptionLabel(m, ai.defaultModel)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {currentModel?.provider === "chatgpt" && ai?.chatgpt && (
            <a className="plan-pill" href={ai.chatgpt.usageUrl} target="_blank" rel="noopener noreferrer" title="Manage usage on chatgpt.com">
              Using ChatGPT plan · Manage usage
            </a>
          )}
          <Menu
            label="Conversation actions"
            trigger={<MoreHorizontal size={16} />}
            items={[
              {
                label: "Delete conversation",
                icon: <Trash2 size={14} />,
                danger: true,
                onSelect: () => {
                  if (window.confirm("Delete this conversation and its history?"))
                    del.mutate(conv.id, { onSuccess: () => navigate("/tutor") });
                },
              },
            ]}
          />
        </div>
        <div className="chat-controls">
          <div className="segmented" role="group" aria-label="Tutoring mode">
            {TUTOR_MODES.map((m) => (
              <button
                key={m}
                aria-pressed={conv.mode === m}
                title={TUTOR_MODE_HINT[m]}
                onClick={() => conv.mode !== m && update.mutate({ id: conv.id, mode: m })}
              >
                {TUTOR_MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <label className="toggle" title="Search your imported materials for this course and cite them">
            <input
              type="checkbox"
              checked={conv.useMaterials}
              onChange={(e) => update.mutate({ id: conv.id, useMaterials: e.target.checked })}
            />
            <span>
              Use my materials <span className="faint">({conv.materialsCount})</span>
            </span>
          </label>
        </div>
      </header>

      <div className="chat-scroll">
        {conv.messages.length === 0 && !pending && <ChatIntro conv={conv} onPick={(t) => setDraft(t)} />}
        {conv.messages.map((m) => (
          <MessageView key={m.id} m={m} onSaveMistake={() => setMistakeFor(m)} />
        ))}
        {pending && (
          <>
            <MessageView m={pending.user} />
            <div className="msg assistant">
              <div className="bubble">
                {pending.text ? (
                  <Markdown source={withCitationLinks(stripMistakeTags(pending.text), pending.sources)} />
                ) : (
                  <p className="faint btn-row">
                    <Spinner />
                    {pending.sources.length
                      ? `Found ${pending.sources.length} relevant excerpt${pending.sources.length > 1 ? "s" : ""} in your materials. Thinking…`
                      : "Thinking…"}
                  </p>
                )}
              </div>
            </div>
          </>
        )}
        {!pending && lastFailed && lastUser && (
          <div className="btn-row" style={{ justifyContent: "center" }}>
            <button className="btn small" onClick={() => void send(lastUser.content)}>
              <RotateCcw size={13} /> Retry last message
            </button>
          </div>
        )}
        <div ref={bottom} />
      </div>

      {ai?.localOnly ? (
        <SetupNotice />
      ) : currentModel?.provider === "chatgpt" && ai?.chatgpt?.limit ? (
        <div className="empty" style={{ marginTop: 8 }}>
          <strong>ChatGPT plan limit reached. Requests are paused.</strong>
          <span>{ai.chatgpt.limit.message}</span>
          <a className="btn small" href={ai.chatgpt.usageUrl} target="_blank" rel="noopener noreferrer">
            Manage usage
          </a>
        </div>
      ) : currentModel && !currentModel.available ? (
        <div className="empty" style={{ marginTop: 8 }}>
          <strong>{currentModel.label} isn't connected.</strong>
          <span>{currentModel.reason}. Pick a connected model above; your conversation stays as it is.</span>
        </div>
      ) : null}

      {solve && (
        <SolvePanel
          attempt={solve}
          busy={!!pending}
          hasMessages={conv.messages.length > 0}
          draft={draft}
          onHint={(level) => void send(hintMessage(level, draft), { hintLevel: level })}
          onCheck={() => void send(checkMessage(draft), { check: true })}
        />
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        {attachments.length > 0 && (
          <div className="attachments">
            {attachments.map((a) => (
              <span key={a.id} className="attachment">
                <img src={a.url} alt={a.title} />
                <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setAttachments(attachments.filter((x) => x.id !== a.id))}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          className="composer-input"
          value={draft}
          rows={Math.min(8, Math.max(2, draft.split("\n").length))}
          placeholder={
            conv.mode === "guided"
              ? "Paste the problem or your working. You'll get hints, not the answer…"
              : conv.mode === "practice"
                ? "e.g. Give me a 6-mark question on capacitors"
                : conv.mode === "review"
                  ? "e.g. Quiz me on my mistakes"
                  : "Ask anything. Use $x^2$ for maths. Paste or attach a photo of a question."
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(draft);
            }
          }}
          onPaste={(e) => {
            const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
            if (imgs.length) {
              e.preventDefault();
              void attachFiles(imgs);
            }
          }}
          aria-label="Message the tutor"
        />
        <div className="composer-bar">
          <div className="btn-row">
            <button type="button" className="btn ghost small" onClick={() => fileInput.current?.click()} disabled={uploading}>
              {uploading ? <Spinner /> : <ImagePlus size={14} />} Image
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/*,.heic,.heif"
              multiple
              hidden
              onChange={(e) => {
                void attachFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            {conv.mode === "guided" && conv.messages.length > 0 && solve?.status !== "active" && (
              <button
                type="button"
                className="btn ghost small"
                disabled={!!pending}
                onClick={() => void send("I've tried. Please show me the full worked solution now.", { revealSolution: true })}
              >
                <BookOpenCheck size={14} /> Reveal full solution
              </button>
            )}
          </div>
          {pending ? (
            <button type="button" className="btn small" onClick={() => abort.current?.abort()}>
              <Square size={12} /> Stop
            </button>
          ) : (
            <button type="submit" className="btn primary small" disabled={!draft.trim()}>
              <Send size={13} /> Send
            </button>
          )}
        </div>
      </form>

      <ConsentDialog
        info={consent?.info ?? null}
        onClose={() => setConsent(null)}
        onGranted={() => {
          const retry = consent?.retry;
          setConsent(null);
          retry?.();
        }}
      />
      <MistakeDialog conv={conv} message={mistakeFor} onClose={() => setMistakeFor(null)} />
    </div>
  );
}

function ChatIntro({ conv, onPick }: { conv: Conversation; onPick: (t: string) => void }) {
  const ideas = useMemo(() => {
    const topic = conv.topic?.title ?? conv.chapter?.title;
    const base: Record<TutorMode, string[]> = {
      explain: [
        topic ? `Explain ${topic} at my syllabus depth.` : "Explain the topic I find hardest in this course.",
        "What are the most common exam mistakes on this?",
      ],
      guided: ["I'm stuck on this problem: …", "Here's my working, where did I go wrong? …"],
      practice: [topic ? `Give me an exam-style question on ${topic}.` : "Give me an exam-style question on my active papers.", "Start with an easy question, then make them harder."],
      review: ["Quiz me on my open mistakes.", "Which of my mistakes come up most often?"],
    };
    return base[conv.mode];
  }, [conv]);
  return (
    <div className="chat-intro">
      <h2>{TUTOR_MODE_LABEL[conv.mode]}</h2>
      <p className="muted">{TUTOR_MODE_HINT[conv.mode]}</p>
      {conv.useMaterials && conv.materialsCount === 0 && (
        <p className="faint" style={{ fontSize: 13 }}>
          No materials imported for this course yet, so answers will come from general knowledge.{" "}
          <Link to="/library" style={{ textDecoration: "underline" }}>
            Add some in the Library
          </Link>
          .
        </p>
      )}
      <div className="chips">
        {ideas.map((t) => (
          <button key={t} type="button" className="btn small" onClick={() => onPick(t)}>
            {t}
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageView({ m, onSaveMistake }: { m: ChatMessage; onSaveMistake?: () => void }) {
  if (m.role === "user") {
    return (
      <div className="msg user">
        <div className="bubble">
          {m.attachments.length > 0 && (
            <div className="attachments">
              {m.attachments.map((a) => (
                <Link key={a.id} to={`/library/${a.id}`} className="attachment">
                  <img src={a.fileUrl} alt={a.title} />
                </Link>
              ))}
            </div>
          )}
          <Markdown source={m.content} />
        </div>
      </div>
    );
  }
  const cited = m.sources.filter((s) => m.cited.includes(s.n));
  const uncited = m.sources.filter((s) => !m.cited.includes(s.n));
  return (
    <div className="msg assistant">
      <div className="bubble">
        {m.content ? <Markdown source={withCitationLinks(m.content, m.sources)} /> : null}
        {m.status === "error" && <p className="error-text">⚠ {m.error}</p>}
        {m.status === "complete" && (
          <div className={clsx("grounding", m.grounding)}>
            {m.grounding === "materials" ? (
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
                          <span className="tag" style={{ marginLeft: 6 }} title="Linked supporting material from another course">
                            {CURRICULUM_LABEL[s.fromCourse.curriculum]} {s.fromCourse.name}
                          </span>
                        )}
                        {s.machineRead && <span className="faint"> · machine-read, check the page</span>}
                        {s.approxMath && <span className="faint"> · maths approximate, check the page</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
                <div className="grounding-note">Anything without an [S] mark is the tutor's general knowledge.</div>
              </>
            ) : (
              <div className="grounding-label">
                General knowledge, not from your materials
                {m.sources.length > 0 && <span className="faint"> · {m.sources.length} excerpts were checked but not cited</span>}
              </div>
            )}
            {uncited.length > 0 && m.grounding === "materials" && (
              <details>
                <summary className="faint">Also searched ({uncited.length})</summary>
                <ul>
                  {uncited.map((s) => (
                    <li key={s.n}>
                      <Link to={`/library/${s.documentId}?page=${s.page}`}>
                        {s.title}
                        {s.pageCount > 1 && ` · page ${s.page}`}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
      {m.status === "complete" && (
        <div className="msg-meta">
          <span title={usageTitle(m)}>
            {TUTOR_MODE_LABEL[m.mode]} · {m.model || m.provider}
            {m.outputTokens > 0 && " · " + usageShort(m)}
          </span>
          {onSaveMistake && (
            <button className="btn ghost small" onClick={onSaveMistake}>
              <NotebookPen size={13} /> Save a mistake
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MistakeDialog({ conv, message, onClose }: { conv: Conversation; message: ChatMessage | null; onClose: () => void }) {
  const create = useCreateMistake();
  const toast = useToast();
  const [summary, setSummary] = useState("");
  const [detail, setDetail] = useState("");
  useEffect(() => {
    if (!message) return;
    setSummary("");
    setDetail(message.content.slice(0, 1200));
  }, [message]);
  return (
    <Modal
      open={!!message}
      onClose={onClose}
      title="Save to mistake notebook"
      description="Describe the misunderstanding in one sentence. It will come back for spaced review."
      onSubmit={() =>
        summary.trim() &&
        create.mutate(
          { courseId: conv.course.id, topicId: conv.topic?.id ?? null, conversationId: conv.id, summary: summary.trim(), detail },
          { onSuccess: () => (toast("Saved to your mistake notebook"), onClose()), onError: (e) => toast(errorMessage(e), "error") },
        )
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!summary.trim() || create.isPending}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        <span>The mistake</span>
        <input className="input" autoFocus value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="e.g. I forget that gravitational potential is negative" />
      </label>
      <label className="field">
        <span>Details (from the tutor's reply)</span>
        <textarea className="textarea" rows={6} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </label>
    </Modal>
  );
}
