import {
  AlarmClock,
  CalendarClock,
  CornerDownLeft,
  History,
  Layers,
  LayoutDashboard,
  Library,
  Lightbulb,
  MessageSquareText,
  Moon,
  NotebookPen,
  NotebookText,
  Plus,
  Search,
  Settings,
  Sun,
  Timer,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useCourses, useFindTopics } from "../lib/api";
import { applyTheme } from "../lib/theme";
import { StatusGlyph } from "./ui";

type Group = "Go to" | "Courses" | "Topics" | "Actions";
type Item = {
  id: string;
  group: Group;
  label: string;
  hint?: string;
  icon: ReactNode;
  color?: string;
  keywords?: string;
  /** Already matched on the server (topics): always shown. */
  matched?: boolean;
  run: () => void;
};

const PAGES: [string, string, ReactNode, string][] = [
  ["/", "Today", <LayoutDashboard size={16} />, "dashboard home"],
  ["/revise", "Exam Tomorrow", <AlarmClock size={16} />, "revision plan cram"],
  ["/tutor", "AI tutor", <MessageSquareText size={16} />, "chat ask explain"],
  ["/solve", "Guided solving", <Lightbulb size={16} />, "problem hints practice"],
  ["/notes", "Revision notes", <NotebookText size={16} />, "summary guide"],
  ["/cards", "Flashcards", <Layers size={16} />, "review spaced repetition"],
  ["/library", "Library", <Library size={16} />, "documents books pdf search"],
  ["/mistakes", "Mistakes", <NotebookPen size={16} />, "retest errors"],
  ["/exams", "Exams & plans", <CalendarClock size={16} />, "countdown"],
  ["/history", "Study history", <History size={16} />, "sessions log"],
  ["/settings", "Settings", <Settings size={16} />, "ai model backup theme"],
];

function matches(q: string, ...text: (string | undefined)[]) {
  const hay = text.join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** ⌘K / Ctrl+K: jump to any page, course or topic, or run a quick action. */
export function CommandPalette({
  open,
  onClose,
  onLogStudy,
  onNewCourse,
}: {
  open: boolean;
  onClose: () => void;
  onLogStudy: () => void;
  onNewCourse: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const { data: courses } = useCourses();
  const topics = useFindTopics(open ? q : "");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setQ("");
      setActive(0);
      d.showModal();
      input.current?.focus();
    } else if (!open && d.open) d.close();
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const done = (f: () => void) => () => {
      onClose();
      f();
    };
    const go = (to: string) => done(() => navigate(to));
    const out: Item[] = PAGES.map(([to, label, icon, kw]) => ({ id: `p${to}`, group: "Go to", label, icon, keywords: kw, run: go(to) }));
    for (const c of courses ?? [])
      out.push({
        id: `c${c.id}`,
        group: "Courses",
        label: `${c.name}${c.code ? ` ${c.code}` : ""}`,
        hint: c.curriculum === "sabis" ? "SABIS" : "Cambridge",
        icon: <span className="course-dot" />,
        color: c.color,
        run: go(`/courses/${c.id}`),
      });
    if (q.trim().length > 1)
      for (const t of topics.data ?? [])
        out.push({
          id: `t${t.id}`,
          group: "Topics",
          label: t.title,
          hint: `${t.courseName}${t.courseCode ? ` ${t.courseCode}` : ""} · ${t.chapterTitle}`,
          icon: <StatusGlyph status={t.status} size={14} />,
          color: t.color,
          matched: true,
          run: go(`/topics/${t.id}`),
        });
    out.push(
      { id: "a-log", group: "Actions", label: "Log a study session", icon: <Timer size={16} />, keywords: "timer minutes", run: done(onLogStudy) },
      { id: "a-course", group: "Actions", label: "New course", icon: <Plus size={16} />, keywords: "add create", run: done(onNewCourse) },
      { id: "a-dark", group: "Actions", label: "Dark theme", icon: <Moon size={16} />, keywords: "appearance mode", run: done(() => applyTheme("dark")) },
      { id: "a-light", group: "Actions", label: "Light theme", icon: <Sun size={16} />, keywords: "appearance mode", run: done(() => applyTheme("light")) },
    );
    const query = q.trim();
    if (!query) return out.filter((i) => i.group === "Go to" || i.group === "Actions");
    return out.filter((i) => i.matched || matches(query, i.label, i.hint, i.keywords));
  }, [courses, topics.data, q, navigate, onClose, onLogStudy, onNewCourse]);

  useEffect(() => setActive((a) => Math.min(a, Math.max(0, items.length - 1))), [items.length]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (items.length ? (a + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (items.length ? (a - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      items[active]?.run();
    }
  };

  let lastGroup = "";
  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label="Command palette"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="palette-box" onKeyDown={onKey}>
        <label className="palette-input">
          <Search size={17} aria-hidden />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            placeholder="Jump to a page, course or topic…"
            aria-label="Search pages, courses and topics"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[active] ? `pi-${items[active]!.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="kbd">esc</span>
        </label>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {items.length === 0 && (
            <div className="palette-empty">{topics.isFetching ? "Searching…" : `Nothing matches “${q.trim()}”.`}</div>
          )}
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.id} role="presentation">
                {head && <div className="palette-group eyebrow">{head}</div>}
                <button
                  type="button"
                  id={`pi-${it.id}`}
                  role="option"
                  aria-selected={i === active}
                  data-index={i}
                  data-color={it.color}
                  className="palette-item"
                  tabIndex={-1}
                  onMouseMove={() => active !== i && setActive(i)}
                  onClick={it.run}
                >
                  <span className="palette-icon">{it.icon}</span>
                  <span className="palette-label">{it.label}</span>
                  {it.hint && <span className="palette-hint">{it.hint}</span>}
                  <CornerDownLeft size={14} className="palette-enter" aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-foot" aria-hidden>
          <span><span className="kbd">↑</span><span className="kbd">↓</span> move</span>
          <span><span className="kbd">↵</span> open</span>
          <span><span className="kbd">⌘K</span> toggle</span>
        </div>
      </div>
    </dialog>
  );
}
