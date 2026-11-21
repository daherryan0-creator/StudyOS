import clsx from "clsx";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  Link2,
  ListPlus,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import type { ChapterWithTopics, CourseDetail, Paper, TopicLite } from "@shared/api";
import {
  CURRICULUM_LABEL,
  PAPER_STATUSES,
  PAPER_STATUS_LABEL,
  isPaperActive,
  type PaperStatus,
  TOPIC_STATUSES,
  TOPIC_STATUS_LABEL,
  nextStatus,
  type TopicStatus,
} from "@shared/domain";
import { CourseDialog, ExamDialog, OutlineDialog } from "../components/dialogs";
import { DocIcon, TextStatusTag, uncertainPages, needsClassificationReview, UploadDialog } from "../components/materials";
import {
  ConfirmDialog,
  CurriculumBadge,
  ErrorState,
  Loading,
  MasteryStrip,
  Menu,
  StatusGlyph,
  StatusLegend,
  errorMessage,
  useToast,
} from "../components/ui";
import {
  useCourse,
  useDocuments,
  useCreateChapter,
  useCreateTopic,
  useDeleteChapter,
  useDeleteTopic,
  useReorderChapters,
  useReorderTopics,
  useUpdateChapter,
  useUpdatePaper,
  useUpdateTopic,
} from "../lib/api";
import { daysLeftLabel, formatDate, minutesLabel, pct, relativeTime } from "../lib/format";

type Filter = "all" | TopicStatus;

function useOpenChapters(course: CourseDetail | undefined) {
  const key = course ? `studyos.open.${course.id}` : "";
  const [open, setOpen] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!course) return;
    let saved: number[] | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "null") as number[] | null;
    } catch {
      /* storage unavailable */
    }
    setOpen(new Set(saved ?? (course.chapters.length <= 6 ? course.chapters.map((c) => c.id) : [])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [course?.id]);
  const update = (next: Set<number>) => {
    setOpen(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      /* ignore */
    }
  };
  return [open, update] as const;
}

export function CoursePage() {
  const id = Number(useParams().id);
  const { data: course, isLoading, error, refetch } = useCourse(id);
  const [editOpen, setEditOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [examOpen, setExamOpen] = useState<{ examId?: number } | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useOpenChapters(course);
  const [newChapter, setNewChapter] = useState("");
  const toast = useToast();
  const createChapter = useCreateChapter();

  const visible = useMemo(() => {
    if (!course) return [];
    const q = query.trim().toLowerCase();
    return course.chapters
      .map((ch) => {
        const chapterMatch = q && ch.title.toLowerCase().includes(q);
        const topics = ch.topics.filter(
          (t) =>
            (filter === "all" || t.status === filter) && (!q || chapterMatch || t.title.toLowerCase().includes(q)),
        );
        return { ch, topics };
      })
      .filter(({ ch, topics }) => (!q && filter === "all") || topics.length > 0 || (q && ch.title.toLowerCase().includes(q)));
  }, [course, query, filter]);

  if (isLoading) return <Loading />;
  if (error || !course) return <ErrorState error={error ?? new Error("Course not found")} retry={refetch} />;

  const total = TOPIC_STATUSES.reduce((s, k) => s + course.counts[k], 0);
  const filtering = query.trim() !== "" || filter !== "all";
  const allOpen = course.chapters.length > 0 && course.chapters.every((c) => open.has(c.id));
  const examToEdit = examOpen?.examId ? course.exams.find((e) => e.id === examOpen.examId) : undefined;

  return (
    <div className="page" data-color={course.color} data-curriculum={course.curriculum}>
      <div className="crumbs">
        <Link to="/">Today</Link>
        <ChevronRight size={13} />
        <span>{CURRICULUM_LABEL[course.curriculum]}</span>
      </div>

      <section className="course-hero">
        <div className="top">
          <div style={{ minWidth: 0 }}>
            <div className="btn-row" style={{ gap: 10 }}>
              <CurriculumBadge curriculum={course.curriculum} />
              {course.level && <span className="eyebrow">{course.level}</span>}
              {course.archived && <span className="tag">Archived</span>}
            </div>
            <h1>
              {course.name}
              {course.code && <span className="code">{course.code}</span>}
            </h1>
            {course.description && <p className="desc">{course.description}</p>}
          </div>
          <div className="btn-row">
            <Link className="btn primary" to={`/tutor/new?courseId=${course.id}`}>
              <MessageSquareText size={15} /> Ask the tutor
            </Link>
            <button className="btn" onClick={() => setOutlineOpen(true)}>
              <Upload size={15} /> Import outline
            </button>
            <button className="btn ghost icon" onClick={() => setEditOpen(true)} aria-label="Edit course">
              <Pencil size={15} />
            </button>
          </div>
        </div>
        <div className="hero-stats">
          <div>
            <div className="num">
              {pct(course.mastery)}
              <small>%</small>
            </div>
            <span className="eyebrow">Mastery</span>
          </div>
          <div>
            <div className="num">
              {course.counts.confident}
              <small> / {total}</small>
            </div>
            <span className="eyebrow">{course.papers.length ? "Active topics confident" : "Topics confident"}</span>
          </div>
          <div>
            <div className="num">{minutesLabel(course.minutesThisWeek)}</div>
            <span className="eyebrow">Last 7 days</span>
          </div>
          <div>
            <div className="num">{course.nextExam ? course.nextExam.daysLeft : "–"}{course.nextExam && <small>d</small>}</div>
            <span className="eyebrow">{course.nextExam ? `To ${course.nextExam.title}` : "No exam set"}</span>
          </div>
        </div>
        {total > 0 && (
          <div style={{ marginTop: 18, display: "grid", gap: 10 }}>
            <MasteryStrip counts={course.counts} />
            <StatusLegend counts={course.counts} />
          </div>
        )}
      </section>

      {course.chapters.length === 0 ? (
        <div className="empty" style={{ marginTop: 28 }}>
          <strong>No chapters yet.</strong>
          <span>
            The quickest start: open your textbook's contents page and paste it into <b>Import outline</b>. Or add
            chapters one by one below.
          </span>
          <div className="btn-row">
            <button className="btn primary small" onClick={() => setOutlineOpen(true)}>
              <Upload size={14} /> Import outline
            </button>
          </div>
        </div>
      ) : (
        <div className="toolbar">
          <div className="btn-row" style={{ flex: 1 }}>
            <label className="search">
              <Search size={15} />
              <input
                className="input"
                placeholder="Find a topic…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search topics"
              />
            </label>
            <div className="segmented" role="group" aria-label="Filter by status">
              <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
                All
              </button>
              {TOPIC_STATUSES.map((s) => (
                <button key={s} aria-pressed={filter === s} onClick={() => setFilter(filter === s ? "all" : s)} title={TOPIC_STATUS_LABEL[s]}>
                  <StatusGlyph status={s} size={13} />
                  <span className="tnum">{course.counts[s]}</span>
                </button>
              ))}
            </div>
          </div>
          <button
            className="btn ghost small"
            onClick={() => setOpen(allOpen ? new Set() : new Set(course.chapters.map((c) => c.id)))}
          >
            {allOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>
      )}

      <div>
        {groupByPaper(course, visible).map((g) => (
          <PaperGroup key={g.paper?.id ?? "none"} course={course} paper={g.paper} filtering={filtering}>
            {g.items.map(({ ch, topics }) => (
              <Chapter
                key={ch.id}
                course={course}
                chapter={ch}
                topics={topics}
                open={filtering || open.has(ch.id)}
                onToggle={() => {
                  const next = new Set(open);
                  next.has(ch.id) ? next.delete(ch.id) : next.add(ch.id);
                  setOpen(next);
                }}
                canAddTopic={!filtering}
              />
            ))}
          </PaperGroup>
        ))}
        {filtering && visible.length === 0 && <p className="faint" style={{ padding: "12px 4px" }}>No topics match.</p>}
      </div>

      <form
        className="add-topic"
        style={{ paddingLeft: 0, marginTop: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          const title = newChapter.trim();
          if (!title) return;
          createChapter.mutate(
            { courseId: course.id, title },
            {
              onSuccess: (ch) => {
                setNewChapter("");
                setOpen(new Set([...open, ch.id]));
              },
              onError: (err) => toast(errorMessage(err), "error"),
            },
          );
        }}
      >
        <input
          className="input"
          placeholder="+ New chapter"
          value={newChapter}
          onChange={(e) => setNewChapter(e.target.value)}
          aria-label="New chapter title"
        />
        {newChapter.trim() && (
          <button className="btn small" type="submit">
            Add chapter
          </button>
        )}
      </form>

      <section className="section">
        <div className="section-head">
          <h2>Exams</h2>
          <button className="btn small" onClick={() => setExamOpen({})}>
            <Plus size={14} /> Add exam
          </button>
        </div>
        {course.exams.length === 0 ? (
          <p className="faint" style={{ fontSize: 14 }}>
            No exams for this course yet.
          </p>
        ) : (
          <div className="list">
            {course.exams.map((e) => (
              <button
                key={e.id}
                className="list-item"
                style={{ textAlign: "left", opacity: e.daysLeft < 0 ? 0.55 : 1 }}
                onClick={() => setExamOpen({ examId: e.id })}
              >
                <div className="grow">
                  <div className="title">{e.title}</div>
                  <div className="sub">
                    {formatDate(e.date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} ·{" "}
                    {daysLeftLabel(e.daysLeft)}
                    {e.paper && ` · ${e.paper}`}
                  </div>
                </div>
                {e.coverage.total > 0 ? (
                  <div style={{ width: 140, display: "grid", gap: 4, textAlign: "right" }}>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {pct(e.coverage.mastery)}% ready · {e.coverage.total} topics
                    </span>
                    <MasteryStrip counts={e.coverage.counts} thin />
                  </div>
                ) : (
                  <span className="tag">No topics linked</span>
                )}
              </button>
            ))}
          </div>
        )}
      </section>

      <CourseMaterials courseId={course.id} />

      <CourseDialog open={editOpen} onClose={() => setEditOpen(false)} course={course} />
      <OutlineDialog
        open={outlineOpen}
        onClose={() => setOutlineOpen(false)}
        courseId={course.id}
        courseName={course.name}
      />
      <ExamDialog
        open={examOpen !== null}
        onClose={() => setExamOpen(null)}
        exam={examToEdit}
        defaultCourseId={course.id}
      />
    </div>
  );
}

type Visible = { ch: ChapterWithTopics; topics: TopicLite[] };

/** Group visible chapters under their paper (course paper order); chapters with no paper go last. */
function groupByPaper(course: CourseDetail, visible: Visible[]) {
  if (course.papers.length === 0) return [{ paper: null, items: visible }];
  const groups = course.papers.map((p) => ({ paper: p as Paper | null, items: visible.filter((v) => v.ch.paperId === p.id) }));
  const loose = visible.filter((v) => v.ch.paperId == null || !course.papers.some((p) => p.id === v.ch.paperId));
  if (loose.length) groups.push({ paper: null, items: loose });
  return groups;
}

function PaperGroup({
  course,
  paper,
  filtering,
  children,
}: {
  course: CourseDetail;
  paper: Paper | null;
  filtering: boolean;
  children: React.ReactNode;
}) {
  const toast = useToast();
  const update = useUpdatePaper();
  const inactive = paper ? !isPaperActive(paper.status) : false;
  const [show, setShow] = useState(!inactive);
  useEffect(() => setShow(!inactive), [inactive]);
  if (!paper) {
    if (course.papers.length === 0) return <>{children}</>;
    return (
      <section className="paper-group">
        <div className="paper-head">
          <div className="paper-title">
            <h2>Other chapters</h2>
          </div>
        </div>
        {children}
      </section>
    );
  }
  const total = TOPIC_STATUSES.reduce((s, k) => s + paper.counts[k], 0);
  const hasChapters = Array.isArray(children) ? children.length > 0 : !!children;
  if (filtering && !hasChapters) return null;
  return (
    <section className={clsx("paper-group", inactive && "inactive")} data-paper-status={paper.status}>
      <div className="paper-head">
        <div className="paper-title">
          <span className="paper-code mono">{paper.code}</span>
          <h2>
            {paper.name} <span className="faint mono" style={{ fontSize: 12 }}>{paper.short}</span>
          </h2>
          {paper.level && <span className="tag">{paper.level}</span>}
          {inactive && (
            <span className="tag">{paper.status === "completed" ? "Completed · kept for reference" : "Not sitting · hidden from progress"}</span>
          )}
        </div>
        <div className="paper-controls">
          <select
            className="select paper-status"
            value={paper.status}
            aria-label={`Status of ${paper.code}`}
            onChange={(e) =>
              update.mutate(
                { id: paper.id, status: e.target.value as PaperStatus },
                {
                  onSuccess: () => toast(`${paper.code} marked ${PAPER_STATUS_LABEL[e.target.value as PaperStatus].toLowerCase()}`),
                  onError: (err) => toast(errorMessage(err), "error"),
                },
              )
            }
          >
            {PAPER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {PAPER_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          {inactive && hasChapters && !filtering && (
            <button className="btn ghost small" onClick={() => setShow((v) => !v)}>
              {show ? "Hide" : "Show"} chapters
            </button>
          )}
        </div>
      </div>
      {(paper.notes || total > 0) && (
        <div className="paper-meta">
          {total > 0 && (
            <div style={{ width: 160 }}>
              <MasteryStrip counts={paper.counts} thin />
            </div>
          )}
          {total > 0 && <span className="tnum">{pct(paper.mastery)}% · {total} topics</span>}
          {paper.notes && <span>{paper.notes}</span>}
        </div>
      )}
      {(show || filtering) && children}
    </section>
  );
}

function Chapter({
  course,
  chapter,
  topics,
  open,
  onToggle,
  canAddTopic,
}: {
  course: CourseDetail;
  chapter: ChapterWithTopics;
  topics: TopicLite[];
  open: boolean;
  onToggle: () => void;
  canAddTopic: boolean;
}) {
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chapter.title);
  const [newTopic, setNewTopic] = useState("");
  const [confirm, setConfirm] = useState(false);
  const rename = useUpdateChapter();
  const del = useDeleteChapter();
  const reorder = useReorderChapters();
  const createTopic = useCreateTopic();

  const idx = course.chapters.findIndex((c) => c.id === chapter.id);
  const move = (dir: -1 | 1) => {
    const ids = course.chapters.map((c) => c.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    reorder.mutate({ courseId: course.id, ids }, { onError: (e) => toast(errorMessage(e), "error") });
  };
  const total = chapter.topics.length;

  return (
    <div className={clsx("chapter", open && "open", !chapter.active && "reference")}>
      <div className="chapter-head">
        <button className="chapter-toggle" onClick={onToggle} aria-expanded={open} aria-label={open ? "Collapse" : "Expand"}>
          <ChevronRight size={15} />
        </button>
        {renaming ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const t = title.trim();
              if (!t) return;
              rename.mutate({ id: chapter.id, title: t }, { onSuccess: () => setRenaming(false) });
            }}
          >
            <input
              className="input inline-edit"
              value={title}
              autoFocus
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => {
                setRenaming(false);
                setTitle(chapter.title);
              }}
              onKeyDown={(e) => e.key === "Escape" && (setRenaming(false), setTitle(chapter.title))}
              aria-label="Chapter title"
            />
          </form>
        ) : (
          <button className="chapter-title" onClick={onToggle} onDoubleClick={() => setRenaming(true)}>
            <h3>{chapter.title}</h3>
            <span className="n">
              {chapter.counts.confident}/{total}
            </span>
          </button>
        )}
        <div className="strip-cell">
          <MasteryStrip counts={chapter.counts} thin />
        </div>
        <div className="chapter-actions">
          <Menu
            label="Chapter actions"
            trigger={<MoreHorizontal size={16} />}
            items={[
              { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(true) },
              { label: "Move up", icon: <ArrowUp size={14} />, onSelect: () => move(-1), disabled: idx === 0 },
              {
                label: "Move down",
                icon: <ArrowDown size={14} />,
                onSelect: () => move(1),
                disabled: idx === course.chapters.length - 1,
              },
              { label: "Delete chapter…", icon: <Trash2 size={14} />, onSelect: () => setConfirm(true), danger: true, divider: true },
            ]}
          />
        </div>
      </div>
      {open && (
        <div className="topics">
          {topics.length === 0 && !canAddTopic && <p className="faint" style={{ padding: "6px 10px", fontSize: 13 }}>No matching topics.</p>}
          {topics.map((t) => (
            <TopicRow key={t.id} topic={t} siblings={chapter.topics} chapterId={chapter.id} />
          ))}
          {canAddTopic && (
            <form
              className="add-topic"
              onSubmit={(e) => {
                e.preventDefault();
                const t = newTopic.trim();
                if (!t) return;
                createTopic.mutate(
                  { chapterId: chapter.id, title: t },
                  { onSuccess: () => setNewTopic(""), onError: (err) => toast(errorMessage(err), "error") },
                );
              }}
            >
              <input
                className="input"
                placeholder="+ Add topic"
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                aria-label={`Add topic to ${chapter.title}`}
              />
              {newTopic.trim() && (
                <button className="btn small" type="submit">
                  <ListPlus size={14} /> Add
                </button>
              )}
            </form>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Delete “${chapter.title}”?`}
        body={`This permanently removes the chapter and its ${total} topic${total === 1 ? "" : "s"}, including their notes and resources.`}
        busy={del.isPending}
        onConfirm={() =>
          del.mutate(chapter.id, {
            onSuccess: () => {
              setConfirm(false);
              toast("Chapter deleted");
            },
          })
        }
      />
    </div>
  );
}

function TopicRow({ topic, siblings, chapterId }: { topic: TopicLite; siblings: TopicLite[]; chapterId: number }) {
  const toast = useToast();
  const update = useUpdateTopic();
  const del = useDeleteTopic();
  const reorder = useReorderTopics();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(topic.title);
  const idx = siblings.findIndex((t) => t.id === topic.id);
  const move = (dir: -1 | 1) => {
    const ids = siblings.map((t) => t.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    reorder.mutate({ chapterId, ids });
  };
  // Track the latest intended status so rapid clicks advance step by step
  // even before React re-renders with the optimistic value.
  const latest = useRef(topic.status);
  useEffect(() => {
    if (!update.isPending) latest.current = topic.status;
  }, [topic.status, update.isPending]);
  const cycle = () => {
    const to = nextStatus(latest.current);
    latest.current = to;
    update.mutate({ id: topic.id, status: to }, { onError: (e) => toast(errorMessage(e), "error") });
  };

  return (
    <div className="topic-row">
      <button
        className="status-btn"
        onClick={cycle}
        title={`${TOPIC_STATUS_LABEL[topic.status]} (click to change)`}
        aria-label={`Status: ${TOPIC_STATUS_LABEL[topic.status]}. Change to ${TOPIC_STATUS_LABEL[nextStatus(topic.status)]}`}
      >
        <StatusGlyph status={topic.status} size={17} />
      </button>
      {renaming ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const t = title.trim();
            if (t) update.mutate({ id: topic.id, title: t }, { onSuccess: () => setRenaming(false) });
          }}
        >
          <input
            className="input inline-edit"
            value={title}
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => (setRenaming(false), setTitle(topic.title))}
            onKeyDown={(e) => e.key === "Escape" && (setRenaming(false), setTitle(topic.title))}
            aria-label="Topic title"
          />
        </form>
      ) : (
        <Link to={`/topics/${topic.id}`} className="t">
          {topic.title}
        </Link>
      )}
      <div className="side">
        {topic.hasNotes && <FileText size={13} aria-label="Has notes" />}
        {topic.resourceCount > 0 && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
            <Link2 size={13} aria-hidden />
            {topic.resourceCount}
          </span>
        )}
        {topic.lastStudiedAt && <span className="hide-sm">{relativeTime(topic.lastStudiedAt)}</span>}
        <span className="hover-only">
          <Menu
            label="Topic actions"
            trigger={<MoreHorizontal size={15} />}
            items={[
              { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(true) },
              { label: "Move up", icon: <ArrowUp size={14} />, onSelect: () => move(-1), disabled: idx <= 0 },
              {
                label: "Move down",
                icon: <ArrowDown size={14} />,
                onSelect: () => move(1),
                disabled: idx < 0 || idx === siblings.length - 1,
              },
              {
                label: "Delete topic",
                icon: <Trash2 size={14} />,
                danger: true,
                divider: true,
                onSelect: () => {
                  if (window.confirm(`Delete “${topic.title}” and its notes?`)) del.mutate(topic.id);
                },
              },
            ]}
          />
        </span>
      </div>
    </div>
  );
}

function CourseMaterials({ courseId }: { courseId: number }) {
  const { data: docs } = useDocuments({ courseId });
  const [open, setOpen] = useState(false);
  return (
    <section className="section">
      <div className="section-head">
        <h2>Materials</h2>
        <div className="btn-row">
          <Link to="/library" className="btn ghost small">
            Library
          </Link>
          <button className="btn small" onClick={() => setOpen(true)}>
            <Plus size={14} /> Add material
          </button>
        </div>
      </div>
      {!docs?.length ? (
        <p className="faint" style={{ fontSize: 14 }}>
          No notes or textbooks imported for this course yet. Imported material lets the tutor answer from your own
          sources, with page references.
        </p>
      ) : (
        <div className="list">
          {docs.slice(0, 8).map((d) => (
            <Link key={d.id} to={`/library/${d.id}`} className="list-item">
              <span className="doc-icon">
                <DocIcon doc={d} />
              </span>
              <div className="grow">
                <div className="title">{d.title}</div>
                <div className="sub">
                  {d.course.id !== courseId
                    ? `Supporting material from ${CURRICULUM_LABEL[d.course.curriculum]} ${d.course.name}`
                    : (d.chapter?.title ?? "Whole course")}
                  {d.source && ` · ${d.source}`}
                </div>
              </div>
              {needsClassificationReview(d) && <span className="tag warn" title={d.notes}>Check classification</span>}
                  <TextStatusTag status={d.textStatus} pages={d.pageCount} withText={d.pagesWithText} toCheck={uncertainPages(d)} />
            </Link>
          ))}
          {docs.length > 8 && (
            <Link to="/library" className="faint" style={{ fontSize: 13, padding: "8px 0" }}>
              + {docs.length - 8} more in the Library
            </Link>
          )}
        </div>
      )}
      <UploadDialog open={open} onClose={() => setOpen(false)} defaults={{ courseId }} />
    </section>
  );
}
