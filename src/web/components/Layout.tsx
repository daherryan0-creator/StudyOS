import clsx from "clsx";
import {
  AlarmClock,
  CalendarClock,
  History,
  Layers,
  Lightbulb,
  NotebookText,
  LayoutDashboard,
  Library,
  MessageSquareText,
  NotebookPen,
  Menu as MenuIcon,
  Plus,
  Search,
  Settings,
  Timer,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import type { TopicDetail } from "@shared/api";
import { CURRICULA, CURRICULUM_LABEL } from "@shared/domain";
import { queryClient, useCourses, useFlashcardDecks, useMistakes } from "../lib/api";
import { pct } from "../lib/format";
import { CommandPalette } from "./CommandPalette";
import { CourseDialog, SessionDialog } from "./dialogs";

export function Layout() {
  const { data: courses } = useCourses();
  const dueMistakes = useMistakes({ status: "open", due: true }).data?.length ?? 0;
  const dueCards = useFlashcardDecks().data?.reduce((n, d) => n + d.due, 0) ?? 0;
  const [drawer, setDrawer] = useState(false);
  const [newCourse, setNewCourse] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setDrawer(false), [location.pathname]);

  // When logging from a course or topic page, preselect it.
  const logDefaults = useMemo(() => {
    const m = /^\/(courses|topics)\/(\d+)/.exec(location.pathname);
    if (!m) return undefined;
    const id = Number(m[2]);
    if (m[1] === "courses") return { courseId: id };
    const topic = queryClient.getQueryData<TopicDetail>(["topic", id]);
    return topic ? { courseId: topic.course.id, topicId: topic.id } : undefined;
    // logOpen is a dependency so the cache is read again each time the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, logOpen]);
  useEffect(() => {
    // "L" anywhere (outside inputs) opens the log-session dialog.
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable], dialog")) return;
      if (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setLogOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const openLog = useCallback(() => setLogOpen(true), []);
  const openNewCourse = useCallback(() => setNewCourse(true), []);

  const navCls = ({ isActive }: { isActive: boolean }) => clsx("nav-link", isActive && "active");

  return (
    <div className={clsx("shell", drawer && "drawer-open")}>
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand">
          <span className="brand-mark">
            Study<em>OS</em>
          </span>
          <span className="brand-sub">G12 · 2026–27</span>
        </div>

        <button className="find-btn" onClick={() => setPaletteOpen(true)}>
          <Search size={15} aria-hidden />
          <span>Find anything</span>
          <span className="kbd">⌘K</span>
        </button>

        <nav className="nav">
          <NavLink to="/" end className={navCls}>
            <LayoutDashboard size={16} /> Today
          </NavLink>
          <NavLink to="/revise" className={navCls}>
            <AlarmClock size={16} /> Exam Tomorrow
          </NavLink>
          <NavLink to="/tutor" className={navCls}>
            <MessageSquareText size={16} /> AI tutor
          </NavLink>
          <NavLink to="/solve" className={navCls}>
            <Lightbulb size={16} /> Guided solving
          </NavLink>
          <NavLink to="/notes" className={navCls}>
            <NotebookText size={16} /> Revision notes
          </NavLink>
          <NavLink to="/cards" className={navCls}>
            <Layers size={16} /> Flashcards
            {!!dueCards && <span className="count">{dueCards} due</span>}
          </NavLink>
          <NavLink to="/library" className={navCls}>
            <Library size={16} /> Library
          </NavLink>
          <NavLink to="/mistakes" className={navCls}>
            <NotebookPen size={16} /> Mistakes
            {!!dueMistakes && <span className="count">{dueMistakes} due</span>}
          </NavLink>
          <NavLink to="/exams" className={navCls}>
            <CalendarClock size={16} /> Exams & plans
          </NavLink>
          <NavLink to="/history" className={navCls}>
            <History size={16} /> Study history
          </NavLink>
          <button className="nav-link" onClick={() => setLogOpen(true)}>
            <Timer size={16} /> Log study
            <span className="count kbd">L</span>
          </button>
        </nav>

        {CURRICULA.map((cur) => (
          <div key={cur}>
            <div className="nav-group-title" data-curriculum={cur}>
              <span className="eyebrow">{CURRICULUM_LABEL[cur]}</span>
            </div>
            <nav className="nav">
              {courses
                ?.filter((c) => c.curriculum === cur)
                .map((c) => (
                  <NavLink key={c.id} to={`/courses/${c.id}`} className={navCls} data-color={c.color}>
                    <span className="course-dot" />
                    <span className="label">
                      {c.name}
                      {c.code && <span className="faint mono" style={{ fontSize: 11 }}> {c.code}</span>}
                    </span>
                    <span className="count">{pct(c.mastery)}%</span>
                  </NavLink>
                ))}
            </nav>
          </div>
        ))}

        <div className="sidebar-foot">
          <button className="nav-link" onClick={() => setNewCourse(true)}>
            <Plus size={16} /> New course
          </button>
          <NavLink to="/settings" className={navCls}>
            <Settings size={16} /> Settings
          </NavLink>
        </div>
      </aside>
      <div className="scrim" onClick={() => setDrawer(false)} />

      <div style={{ minWidth: 0 }}>
        <header className="topbar">
          <button className="btn ghost icon" onClick={() => setDrawer(true)} aria-label="Open menu">
            <MenuIcon size={18} />
          </button>
          <span className="brand-mark" style={{ fontSize: 19 }}>
            Study<em>OS</em>
          </span>
          <span className="topbar-actions">
            <button className="btn ghost icon" onClick={() => setPaletteOpen(true)} aria-label="Find anything">
              <Search size={18} />
            </button>
            <button className="btn ghost icon" onClick={() => setLogOpen(true)} aria-label="Log study">
              <Timer size={18} />
            </button>
          </span>
        </header>
        <main className="main">
          <Outlet />
        </main>
        <nav className="tabbar" aria-label="Quick navigation">
          <NavLink to="/" end>
            <LayoutDashboard size={18} />
            Today
          </NavLink>
          <NavLink to="/exams">
            <CalendarClock size={18} />
            Exams
          </NavLink>
          <NavLink to="/tutor">
            <MessageSquareText size={18} />
            Tutor
          </NavLink>
          <NavLink to="/library">
            <Library size={18} />
            Library
          </NavLink>
          <NavLink to="/settings">
            <Settings size={18} />
            Settings
          </NavLink>
        </nav>
      </div>

      <CourseDialog open={newCourse} onClose={() => setNewCourse(false)} />
      <SessionDialog open={logOpen} onClose={() => setLogOpen(false)} defaults={logDefaults} />
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        onLogStudy={openLog}
        onNewCourse={openNewCourse}
      />
    </div>
  );
}
