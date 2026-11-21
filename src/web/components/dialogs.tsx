/** Form dialogs. Each owns its form state and calls one mutation. */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { CourseDetail, Exam } from "@shared/api";
import {
  COURSE_COLORS,
  CURRICULA,
  CURRICULUM_LABEL,
  EXAM_KINDS,
  EXAM_KIND_LABEL,
  parseOutline,
  todayISO,
  type CourseColor,
  type Curriculum,
  type ExamKind,
} from "@shared/domain";
import {
  useCourse,
  useCourses,
  useCreateCourse,
  useCreateExam,
  useDeleteCourse,
  useDeleteExam,
  useImportOutline,
  useLogSession,
  useUpdateCourse,
  useUpdateExam,
} from "../lib/api";
import { ConfirmDialog, Modal, StatusGlyph, errorMessage, useToast } from "./ui";

// ------------------------------------------------------------------ course

export function CourseDialog({
  open,
  onClose,
  course,
  defaultCurriculum = "sabis",
}: {
  open: boolean;
  onClose: () => void;
  course?: CourseDetail;
  defaultCurriculum?: Curriculum;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const create = useCreateCourse();
  const update = useUpdateCourse();
  const del = useDeleteCourse();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [f, setF] = useState({
    curriculum: defaultCurriculum as Curriculum,
    name: "",
    code: "",
    level: "",
    color: "slate" as CourseColor,
    description: "",
  });
  useEffect(() => {
    if (!open) return;
    setF(
      course
        ? {
            curriculum: course.curriculum,
            name: course.name,
            code: course.code,
            level: course.level,
            color: course.color,
            description: course.description,
          }
        : { curriculum: defaultCurriculum, name: "", code: "", level: "", color: "slate", description: "" },
    );
  }, [open, course, defaultCurriculum]);

  const busy = create.isPending || update.isPending;
  const submit = () => {
    if (!f.name.trim()) return;
    if (course) {
      update.mutate(
        { id: course.id, ...f },
        {
          onSuccess: () => {
            toast("Course saved");
            onClose();
          },
          onError: (e) => toast(errorMessage(e), "error"),
        },
      );
    } else {
      create.mutate(f, {
        onSuccess: (c) => {
          onClose();
          navigate(`/courses/${c.id}`);
        },
        onError: (e) => toast(errorMessage(e), "error"),
      });
    }
  };

  return (
    <>
      <Modal
        open={open && !confirmDelete}
        onClose={onClose}
        title={course ? "Edit course" : "New course"}
        description={course ? undefined : "Courses live under one curriculum so SABIS and Cambridge never mix."}
        onSubmit={submit}
        footer={
          <>
            {course && (
              <>
                <button
                  type="button"
                  className="btn ghost spacer"
                  onClick={() =>
                    update.mutate(
                      { id: course.id, archived: !course.archived },
                      { onSuccess: () => (toast(course.archived ? "Course restored" : "Course archived"), onClose()) },
                    )
                  }
                >
                  {course.archived ? "Unarchive" : "Archive"}
                </button>
                <button type="button" className="btn ghost" onClick={() => setConfirmDelete(true)}>
                  Delete…
                </button>
              </>
            )}
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !f.name.trim()}>
              {course ? "Save" : "Create course"}
            </button>
          </>
        }
      >
        <div className="field">
          <span>Curriculum</span>
          <div className="segmented" role="group" aria-label="Curriculum">
            {CURRICULA.map((c) => (
              <button
                type="button"
                key={c}
                aria-pressed={f.curriculum === c}
                onClick={() => setF({ ...f, curriculum: c })}
              >
                {CURRICULUM_LABEL[c]}
              </button>
            ))}
          </div>
        </div>
        <div className="form-grid">
          <label className="field span-2">
            <span>Name</span>
            <input
              className="input"
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
              placeholder="e.g. Further Mathematics"
              autoFocus
              required
            />
          </label>
          <label className="field">
            <span>Code</span>
            <input
              className="input mono"
              value={f.code}
              onChange={(e) => setF({ ...f, code: e.target.value })}
              placeholder="e.g. 9231"
            />
          </label>
          <label className="field">
            <span>Level</span>
            <input
              className="input"
              value={f.level}
              onChange={(e) => setF({ ...f, level: e.target.value })}
              placeholder="e.g. AS & A Level"
            />
          </label>
          <label className="field span-2">
            <span>Description</span>
            <textarea
              className="textarea"
              rows={2}
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              placeholder="Components you're sitting, teacher, textbook…"
            />
          </label>
        </div>
        <div className="field">
          <span>Colour</span>
          <div className="swatches">
            {COURSE_COLORS.map((c) => (
              <button
                type="button"
                key={c}
                className="swatch"
                data-color={c}
                aria-label={c}
                aria-pressed={f.color === c}
                onClick={() => setF({ ...f, color: c })}
              />
            ))}
          </div>
        </div>
      </Modal>
      {course && (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title={`Delete ${course.name}?`}
          body={`This permanently deletes ${course.chapters.length} chapters, their topics, notes, resources, exams and study sessions for this course. Archive it instead if you might want it back.`}
          confirmLabel="Delete course"
          busy={del.isPending}
          onConfirm={() =>
            del.mutate(course.id, {
              onSuccess: () => {
                toast("Course deleted");
                setConfirmDelete(false);
                onClose();
                navigate("/");
              },
              onError: (e) => toast(errorMessage(e), "error"),
            })
          }
        />
      )}
    </>
  );
}

// ----------------------------------------------------------------- outline

const OUTLINE_EXAMPLE = `Chapter 1: Integration techniques
  - Integration by substitution
  - Integration by parts
  - Partial fractions
Chapter 2: Applications of integration
  - Area between curves
  - Volumes of revolution`;

export function OutlineDialog({
  open,
  onClose,
  courseId,
  courseName,
}: {
  open: boolean;
  onClose: () => void;
  courseId: number;
  courseName: string;
}) {
  const toast = useToast();
  const imp = useImportOutline();
  const [text, setText] = useState("");
  useEffect(() => {
    if (open) setText("");
  }, [open]);
  const parsed = useMemo(() => parseOutline(text), [text]);
  const topicCount = parsed.reduce((s, c) => s + c.topics.length, 0);

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={`Import outline into ${courseName}`}
      description="Paste a table of contents. Unindented lines become chapters; indented or bulleted lines become topics. Chapters are added after the existing ones."
      onSubmit={() =>
        imp.mutate(
          { courseId, text },
          {
            onSuccess: (r) => {
              toast(`Added ${r.chapters} chapters and ${r.topics} topics`);
              onClose();
            },
            onError: (e) => toast(errorMessage(e), "error"),
          },
        )
      }
      footer={
        <>
          <span className="faint spacer" style={{ fontSize: 13 }}>
            {parsed.length ? `${parsed.length} chapters · ${topicCount} topics` : "Nothing parsed yet"}
          </span>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!parsed.length || imp.isPending}>
            Import
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>Outline</span>
          <textarea
            className="textarea mono"
            style={{ minHeight: 280, fontSize: 13 }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={OUTLINE_EXAMPLE}
            autoFocus
          />
        </label>
        <div className="field">
          <span>Preview</span>
          <div className="coverage-picker" style={{ minHeight: 280 }}>
            {parsed.length === 0 && <p className="faint" style={{ padding: 8, fontSize: 13 }}>Your chapters will appear here.</p>}
            {parsed.map((c, i) => (
              <div key={i} className="coverage-chapter">
                <div className="check chapter-check" style={{ cursor: "default" }}>
                  {c.title}
                </div>
                <div className="kids">
                  {c.topics.map((t, j) => (
                    <div key={j} className="check" style={{ cursor: "default" }} data-status="not_started">
                      <StatusGlyph status="not_started" size={13} />
                      {t}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// -------------------------------------------------------------------- exam

export function ExamDialog({
  open,
  onClose,
  exam,
  defaultCourseId,
}: {
  open: boolean;
  onClose: () => void;
  exam?: Exam;
  defaultCourseId?: number;
}) {
  const toast = useToast();
  const { data: courses } = useCourses();
  const create = useCreateExam();
  const update = useUpdateExam();
  const del = useDeleteExam();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [f, setF] = useState({
    courseId: 0,
    paperId: null as number | null,
    title: "",
    kind: "test" as ExamKind,
    date: todayISO(),
    paper: "",
    notes: "",
    topicIds: [] as number[],
  });
  useEffect(() => {
    if (!open) return;
    setF(
      exam
        ? {
            courseId: exam.courseId,
            paperId: exam.paperId,
            title: exam.title,
            kind: exam.kind,
            date: exam.date,
            paper: exam.paper,
            notes: exam.notes,
            topicIds: exam.topicIds,
          }
        : {
            courseId: defaultCourseId ?? courses?.[0]?.id ?? 0,
            paperId: null,
            title: "",
            kind: "test",
            date: todayISO(),
            paper: "",
            notes: "",
            topicIds: [],
          },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exam, defaultCourseId]);
  useEffect(() => {
    if (open && !f.courseId && courses?.[0]) setF((x) => ({ ...x, courseId: courses[0]!.id }));
  }, [open, courses, f.courseId]);

  const { data: course } = useCourse(f.courseId || NaN);
  const selected = new Set(f.topicIds);
  const toggle = (ids: number[], on: boolean) => {
    const s = new Set(f.topicIds);
    for (const id of ids) on ? s.add(id) : s.delete(id);
    setF({ ...f, topicIds: [...s] });
  };
  const allTopicIds = course?.chapters.flatMap((c) => c.topics.map((t) => t.id)) ?? [];

  const submit = () => {
    const payload = { ...f, title: f.title.trim() };
    if (!payload.title || !payload.courseId) return;
    const opts = {
      onSuccess: () => {
        toast(exam ? "Exam updated" : "Exam added");
        onClose();
      },
      onError: (e: Error) => toast(errorMessage(e), "error"),
    };
    if (exam) update.mutate({ id: exam.id, ...payload }, opts);
    else create.mutate(payload, opts);
  };

  return (
    <>
      <Modal
        open={open && !confirmDelete}
        onClose={onClose}
        wide
        title={exam ? "Edit exam" : "Add an exam"}
        description="Tick the topics it covers. Readiness is your mastery across exactly those topics."
        onSubmit={submit}
        footer={
          <>
            {exam && (
              <button type="button" className="btn ghost spacer" onClick={() => setConfirmDelete(true)}>
                Delete…
              </button>
            )}
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={!f.title.trim() || !f.courseId || create.isPending || update.isPending}
            >
              {exam ? "Save" : "Add exam"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field span-2">
            <span>Title</span>
            <input
              className="input"
              value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              placeholder="e.g. Paper 1 mock, Chapter 4 test"
              autoFocus
              required
            />
          </label>
          <label className="field">
            <span>Course</span>
            <select
              className="select"
              value={f.courseId}
              onChange={(e) => setF({ ...f, courseId: Number(e.target.value), paperId: null, topicIds: [] })}
            >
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
          </label>
          <label className="field">
            <span>Date</span>
            <input
              className="input"
              type="date"
              value={f.date}
              onChange={(e) => setF({ ...f, date: e.target.value })}
              required
            />
          </label>
          <label className="field">
            <span>Type</span>
            <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ExamKind })}>
              {EXAM_KINDS.map((k) => (
                <option key={k} value={k}>
                  {EXAM_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {course && course.papers.length > 0 && (
            <label className="field">
              <span>Cambridge paper</span>
              <select
                className="select"
                value={f.paperId ?? ""}
                onChange={(e) => {
                  const paperId = e.target.value ? Number(e.target.value) : null;
                  // Pre-select that paper's active topics when nothing is chosen yet.
                  const ids =
                    paperId && f.topicIds.length === 0
                      ? course.chapters.filter((c) => c.paperId === paperId).flatMap((c) => c.topics.map((t) => t.id))
                      : f.topicIds;
                  setF({ ...f, paperId, topicIds: ids });
                }}
              >
                <option value="">Not a specific paper</option>
                {course.papers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                    {p.status === "completed" ? " (completed)" : p.status === "not_sitting" ? " (not sitting)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Paper / component</span>
            <input
              className="input"
              value={f.paper}
              onChange={(e) => setF({ ...f, paper: e.target.value })}
              placeholder="e.g. Paper 3, Pure Mathematics"
            />
          </label>
          <label className="field span-2">
            <span>Notes</span>
            <textarea
              className="textarea"
              rows={2}
              value={f.notes}
              onChange={(e) => setF({ ...f, notes: e.target.value })}
              placeholder="Room, calculator rules, what the teacher said will come up…"
            />
          </label>
        </div>
        <div className="field">
          <span style={{ display: "flex", justifyContent: "space-between" }}>
            Topics covered · {f.topicIds.length} selected
            {allTopicIds.length > 0 && (
              <button
                type="button"
                className="btn ghost small"
                onClick={() => toggle(allTopicIds, f.topicIds.length !== allTopicIds.length)}
              >
                {f.topicIds.length === allTopicIds.length ? "Clear all" : "Select all"}
              </button>
            )}
          </span>
          <div className="coverage-picker">
            {!course?.chapters.length && (
              <p className="faint" style={{ padding: 8, fontSize: 13 }}>
                This course has no topics yet. Add chapters on the course page first, or save the exam now and add coverage later.
              </p>
            )}
            {course?.chapters.map((ch) => {
              const ids = ch.topics.map((t) => t.id);
              const n = ids.filter((id) => selected.has(id)).length;
              if (!ids.length) return null;
              return (
                <div key={ch.id} className="coverage-chapter">
                  <label className="check chapter-check">
                    <input
                      type="checkbox"
                      checked={n === ids.length}
                      ref={(el) => {
                        if (el) el.indeterminate = n > 0 && n < ids.length;
                      }}
                      onChange={(e) => toggle(ids, e.target.checked)}
                    />
                    {ch.title}
                    <span className="faint mono" style={{ marginLeft: "auto", fontSize: 11 }}>
                      {n}/{ids.length}
                    </span>
                  </label>
                  <div className="kids">
                    {ch.topics.map((t) => (
                      <label key={t.id} className="check">
                        <input
                          type="checkbox"
                          checked={selected.has(t.id)}
                          onChange={(e) => toggle([t.id], e.target.checked)}
                        />
                        <StatusGlyph status={t.status} size={13} />
                        {t.title}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Modal>
      {exam && (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title={`Delete “${exam.title}”?`}
          body="The exam and its topic coverage list are removed. Your topics and notes are not affected."
          busy={del.isPending}
          onConfirm={() =>
            del.mutate(exam.id, {
              onSuccess: () => {
                toast("Exam deleted");
                setConfirmDelete(false);
                onClose();
              },
            })
          }
        />
      )}
    </>
  );
}

// ----------------------------------------------------------------- session

export function SessionDialog({
  open,
  onClose,
  defaults,
}: {
  open: boolean;
  onClose: () => void;
  defaults?: { courseId?: number; topicId?: number | null; minutes?: number };
}) {
  const toast = useToast();
  const { data: courses } = useCourses();
  const log = useLogSession();
  const [f, setF] = useState({ courseId: 0, topicId: 0, minutes: 45, date: todayISO(), note: "" });
  useEffect(() => {
    if (!open) return;
    setF({
      courseId: defaults?.courseId ?? courses?.[0]?.id ?? 0,
      topicId: defaults?.topicId ?? 0,
      minutes: defaults?.minutes ?? 45,
      date: todayISO(),
      note: "",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && !f.courseId && courses?.[0]) setF((x) => ({ ...x, courseId: courses[0]!.id }));
  }, [open, courses, f.courseId]);
  const { data: course } = useCourse(f.courseId || NaN);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Log study time"
      description="Sessions build your streak, weekly totals and topic history."
      onSubmit={() =>
        log.mutate(
          {
            courseId: f.courseId,
            topicId: f.topicId || null,
            minutes: f.minutes,
            date: f.date,
            note: f.note,
          },
          {
            onSuccess: () => {
              toast(`Logged ${f.minutes} minutes`);
              onClose();
            },
            onError: (e) => toast(errorMessage(e), "error"),
          },
        )
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={!f.courseId || f.minutes < 1 || log.isPending}
          >
            Log session
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>Course</span>
          <select
            className="select"
            value={f.courseId}
            onChange={(e) => setF({ ...f, courseId: Number(e.target.value), topicId: 0 })}
          >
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
        </label>
        <label className="field">
          <span>Topic (optional)</span>
          <select
            className="select"
            value={f.topicId}
            onChange={(e) => setF({ ...f, topicId: Number(e.target.value) })}
          >
            <option value={0}>Whole course</option>
            {course?.chapters.map((ch) =>
              ch.topics.length ? (
                <optgroup key={ch.id} label={ch.title}>
                  {ch.topics.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </optgroup>
              ) : null,
            )}
          </select>
        </label>
        <label className="field">
          <span>Minutes</span>
          <input
            className="input tnum"
            type="number"
            min={1}
            max={1440}
            value={f.minutes}
            onChange={(e) => setF({ ...f, minutes: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
        <label className="field">
          <span>Date</span>
          <input
            className="input"
            type="date"
            max={todayISO()}
            value={f.date}
            onChange={(e) => setF({ ...f, date: e.target.value })}
          />
        </label>
        <div className="chips span-2">
          {[15, 25, 45, 60, 90, 120].map((m) => (
            <button
              type="button"
              key={m}
              className="btn small"
              aria-pressed={f.minutes === m}
              style={f.minutes === m ? { borderColor: "var(--focus)" } : undefined}
              onClick={() => setF({ ...f, minutes: m })}
            >
              {m < 60 ? `${m}m` : `${m / 60}h`}
            </button>
          ))}
        </div>
        <label className="field span-2">
          <span>Note</span>
          <input
            className="input"
            value={f.note}
            onChange={(e) => setF({ ...f, note: e.target.value })}
            placeholder="What did you cover? Past paper 2023 P1 Q1–6…"
          />
        </label>
      </div>
    </Modal>
  );
}
