import { Download } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useCourses } from "../lib/api";
import { applyTheme, getThemePref, type ThemePref } from "../lib/theme";

export function SettingsPage() {
  const [theme, setTheme] = useState<ThemePref>(getThemePref());
  const { data: archived } = useCourses(true);
  const archivedCourses = archived?.filter((c) => c.archived) ?? [];

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <span className="eyebrow">Settings</span>
          <h1>Your workspace</h1>
        </div>
      </header>

      <div className="settings-row">
        <div>
          <h3>Appearance</h3>
          <p>Dark is tuned for long evening sessions. System follows your Mac.</p>
        </div>
        <div className="segmented" role="group" aria-label="Theme">
          {(["dark", "light", "system"] as ThemePref[]).map((t) => (
            <button
              key={t}
              aria-pressed={theme === t}
              onClick={() => {
                setTheme(t);
                applyTheme(t);
              }}
            >
              {t[0]!.toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="settings-row">
        <div>
          <h3>Back up your data</h3>
          <p>
            Downloads everything (courses, chapters, topics, notes, exams and sessions) as one JSON file. Keep a copy
            somewhere safe now and then.
          </p>
        </div>
        <a className="btn" href="/api/export" download>
          <Download size={15} /> Export backup
        </a>
      </div>

      <div className="settings-row">
        <div>
          <h3>Privacy & storage</h3>
          <p>
            StudyOS runs only on this computer. Data lives in a SQLite file in the project's <code className="mono">data/</code>{" "}
            folder, and the server only listens on 127.0.0.1, so nothing is reachable from your network or the
            internet. No accounts, no analytics. When AI tutoring arrives (Phase 3), you'll be asked before any of your
            material is sent to a model provider.
          </p>
        </div>
      </div>

      <div className="settings-row">
        <div>
          <h3>Archived courses</h3>
          {archivedCourses.length === 0 ? (
            <p>None. Archive a course from its edit dialog to hide it without deleting anything.</p>
          ) : (
            <p>
              {archivedCourses.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ", "}
                  <Link to={`/courses/${c.id}`} style={{ textDecoration: "underline" }}>
                    {c.name}
                    {c.code && ` ${c.code}`}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </div>
      </div>

      <div className="settings-row">
        <div>
          <h3>Keyboard</h3>
          <p>
            <span className="kbd">L</span> log study time · <span className="kbd">⌘S</span> save notes now ·{" "}
            <span className="kbd">Esc</span> close dialogs · double-click a chapter title to rename it.
          </p>
        </div>
      </div>
    </div>
  );
}
