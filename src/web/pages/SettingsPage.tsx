import { Download, Globe, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { AI_CONSENT_SCOPES } from "@shared/domain";
import { Spinner } from "../components/ui";
import { useAiStatus, useCourses, useRevokeConsent, useSetProvider } from "../lib/api";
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

      <AiSettings />

      <div className="settings-row">
        <div>
          <h3>Back up your data</h3>
          <p>
            Downloads your courses, notes, exams, sessions, material text, tutor conversations and mistakes as one
            JSON file. The original uploaded files stay in the <code className="mono">data/uploads</code> folder, so
            copy the whole <code className="mono">data/</code> folder (with StudyOS stopped) for a complete backup.
            StudyOS also snapshots the database to <code className="mono">data/backups</code> before every upgrade.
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
            StudyOS runs only on this computer. Data and uploaded files live in the project's{" "}
            <code className="mono">data/</code> folder, and the server only listens on 127.0.0.1, so nothing is reachable
            from your network or the internet. No accounts, no analytics. A hosted AI model only receives what you
            allow above, per request; whole files are never uploaded.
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

const SCOPE_LABEL = { chat: "Messages & course context", materials: "Excerpts from your materials", images: "Images" } as const;

function AiSettings() {
  const { data, isLoading } = useAiStatus();
  const setProvider = useSetProvider();
  const revoke = useRevokeConsent();
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#ai") document.getElementById("ai")?.scrollIntoView({ block: "start" });
  }, [hash, data]);
  return (
    <section id="ai" className="settings-row" style={{ display: "block" }}>
      <h3>AI tutor</h3>
      <p>
        StudyOS can use Claude through the Anthropic API (best quality, billed per use to your Anthropic API account,
        separate from any Claude subscription) or a free local model through Ollama (private, runs on this Mac,
        weaker). Keys live only in StudyOS's <code className="mono">.env</code> file on this computer and never reach
        the browser.
      </p>
      {isLoading || !data ? (
        <Spinner />
      ) : (
        <>
          <div className="segmented" role="group" aria-label="Which AI to use" style={{ margin: "14px 0" }}>
            <button aria-pressed={!data.chosen} onClick={() => setProvider.mutate("auto")}>
              Automatic
            </button>
            {data.providers.map((p) => (
              <button key={p.id} aria-pressed={data.chosen === p.id} onClick={() => setProvider.mutate(p.id)}>
                {p.label}
              </button>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 13 }}>
            {data.active
              ? `Answering now: ${data.providers.find((p) => p.id === data.active)?.label}.`
              : data.chosen
                ? "Your chosen provider isn't ready. StudyOS won't switch to a different one on its own."
                : "No provider is ready yet. Follow one of the setups below."}{" "}
            Automatic prefers a ready local model, then Claude.
          </p>
          <div className="provider-grid">
            {data.providers.map((p) => (
              <div key={p.id} className="provider-card">
                <div className="btn-row" style={{ justifyContent: "space-between" }}>
                  <strong className="btn-row" style={{ gap: 6 }}>
                    {p.local ? <Lock size={14} /> : <Globe size={14} />} {p.label}
                  </strong>
                  <span className={p.available ? "tag" : "tag warn"}>{p.available ? "Ready" : "Not set up"}</span>
                </div>
                <p className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>
                  Model: <span className="mono">{p.model}</span>
                  {p.vision ? " · reads images" : " · text only"}
                  {!p.available && p.reason ? ` · ${p.reason}` : ""}
                </p>
                <p style={{ fontSize: 13, marginTop: 8 }}>{p.dataFlow}</p>
                {!p.local && (
                  <div style={{ marginTop: 8, fontSize: 13 }}>
                    <span className="muted">Allowed: </span>
                    {AI_CONSENT_SCOPES.filter((s) => p.consent[s]).map((s) => SCOPE_LABEL[s]).join(", ") || "nothing yet (you'll be asked)"}
                    {AI_CONSENT_SCOPES.some((s) => p.consent[s]) && (
                      <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => revoke.mutate(p.id)}>
                        Withdraw
                      </button>
                    )}
                  </div>
                )}
                {!p.available && p.id === "anthropic" && (
                  <ol className="setup-steps">
                    <li>
                      Create an API key at <span className="mono">console.anthropic.com</span> and add prepaid credit (you
                      can set a monthly spend limit there).
                    </li>
                    <li>
                      In the StudyOS folder, copy <span className="mono">.env.example</span> to{" "}
                      <span className="mono">.env</span> and set <span className="mono">ANTHROPIC_API_KEY=…</span>. Don't
                      paste keys into chats.
                    </li>
                    <li>Restart StudyOS. Optional: <span className="mono">STUDYOS_ANTHROPIC_MODEL</span> to pick a cheaper model.</li>
                  </ol>
                )}
                {!p.available && p.id === "ollama" && (
                  <ol className="setup-steps">
                    <li>Install Ollama for macOS from ollama.com and open it.</li>
                    <li>
                      In Terminal run <span className="mono">ollama pull qwen3:8b</span> (about 5 GB). For reading photos,
                      also <span className="mono">ollama pull qwen2.5vl:7b</span>.
                    </li>
                    <li>This page updates by itself once the model is available.</li>
                  </ol>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
