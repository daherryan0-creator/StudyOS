import { DatabaseBackup, Download, Globe, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import type { ProviderUsage, UsageLimits } from "@shared/api";
import { AI_CONSENT_SCOPES } from "@shared/domain";
import { formatUsd } from "@shared/models";
import { Spinner, errorMessage, useToast } from "../components/ui";
import {
  useAiStatus,
  useBackupNow,
  useCourses,
  useRevokeConsent,
  useSetDefaultModel,
  useSetLimits,
} from "../lib/api";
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
        <div className="btn-row">
          <BackupNow />
          <a className="btn" href="/api/export" download>
            <Download size={15} /> Export JSON
          </a>
        </div>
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

const SETUP: Record<string, { steps: string[] }> = {
  anthropic: {
    steps: [
      "Create a key at console.anthropic.com → API keys, and add prepaid credit (you can also set a spend limit there).",
      "Paste it after ANTHROPIC_API_KEY= in StudyOS's .env file (never in a chat), save, and restart StudyOS.",
    ],
  },
  openai: {
    steps: [
      "Create a key at platform.openai.com → API keys (a project key is best), and add prepaid credit. ChatGPT Plus does not cover API use.",
      "Paste it after OPENAI_API_KEY= in StudyOS's .env file (never in a chat), save, and restart StudyOS.",
    ],
  },
  ollama: {
    steps: [
      "Install Ollama for macOS from ollama.com and open it.",
      "In Terminal run: ollama pull qwen3:8b (about 5 GB). For photos also: ollama pull qwen2.5vl:7b.",
    ],
  },
};

function AiSettings() {
  const { data, isLoading } = useAiStatus();
  const setDefault = useSetDefaultModel();
  const revoke = useRevokeConsent();
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#ai") document.getElementById("ai")?.scrollIntoView({ block: "start" });
  }, [hash, data]);
  return (
    <section id="ai" className="settings-row" style={{ display: "block" }}>
      <h3>AI tutor</h3>
      <p>
        Each provider works on its own; connect any one of them. API use is billed per token by Anthropic or OpenAI,
        separately from Claude or ChatGPT subscriptions. Keys live only in StudyOS's <code className="mono">.env</code>{" "}
        file on this Mac. They're never shown here, logged, stored in the database or sent to the browser.
      </p>
      {isLoading || !data ? (
        <Spinner />
      ) : (
        <>
          {data.localOnly && (
            <p className="tag warn" style={{ marginTop: 10, height: "auto", padding: "6px 10px" }}>
              Local-only mode: no provider connected. Everything except AI replies and AI transcription works.
            </p>
          )}
          <label className="field" style={{ maxWidth: 420, marginTop: 14 }}>
            <span>Default model for new conversations and transcription</span>
            <select className="select" value={data.defaultModel} onChange={(e) => setDefault.mutate(e.target.value)}>
              {data.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} · {m.role}
                  {m.available ? "" : " (not connected)"}
                </option>
              ))}
            </select>
            <small>You can switch model inside any conversation without losing its history.</small>
          </label>

          <div className="provider-grid">
            {data.providers.map((p) => (
              <div key={p.id} className="provider-card">
                <div className="btn-row" style={{ justifyContent: "space-between" }}>
                  <strong className="btn-row" style={{ gap: 6 }}>
                    {p.local ? <Lock size={14} /> : <Globe size={14} />} {p.label}
                  </strong>
                  <span className={p.available ? "tag" : "tag warn"}>{p.available ? "Key configured" : "Not connected"}</span>
                </div>
                <p className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>
                  Models:{" "}
                  {data.models
                    .filter((m) => m.provider === p.id)
                    .map((m) => (m.price ? `${m.label} ($${m.price.input}/$${m.price.output} per M tokens)` : m.label))
                    .join(" · ")}
                </p>
                {!p.available && p.reason && (
                  <p className="faint" style={{ fontSize: 12.5 }}>
                    {p.reason}
                  </p>
                )}
                <p style={{ fontSize: 13, marginTop: 8 }}>{p.dataFlow}</p>
                {!p.local && (
                  <div style={{ marginTop: 8, fontSize: 13 }}>
                    <span className="muted">You've allowed: </span>
                    {AI_CONSENT_SCOPES.filter((s) => p.consent[s]).map((s) => SCOPE_LABEL[s]).join(", ") || "nothing yet (you'll be asked first)"}
                    {AI_CONSENT_SCOPES.some((s) => p.consent[s]) && (
                      <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => revoke.mutate(p.id)}>
                        Withdraw
                      </button>
                    )}
                  </div>
                )}
                {!p.available && SETUP[p.id] && (
                  <ol className="setup-steps">
                    {SETUP[p.id]!.steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </div>

          <LimitsForm limits={data.limits} />
          <UsageTable usage={data.usage} />
        </>
      )}
    </section>
  );
}

function LimitsForm({ limits }: { limits: UsageLimits }) {
  const save = useSetLimits();
  const toast = useToast();
  const [f, setF] = useState(limits);
  useEffect(() => setF(limits), [limits]);
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Number(v)));
  const field = (scope: "daily" | "monthly", p: "anthropic" | "openai") => (
    <input
      className="input limit-input tnum"
      type="number"
      min={0}
      step={0.5}
      placeholder="no limit"
      value={f[scope][p] ?? ""}
      onChange={(e) => setF({ ...f, [scope]: { ...f[scope], [p]: num(e.target.value) } })}
      aria-label={`${scope} ${p} limit in USD`}
    />
  );
  return (
    <form
      className="provider-card"
      style={{ marginTop: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(f, { onSuccess: () => toast("Spending limits saved"), onError: (er) => toast(errorMessage(er), "error") });
      }}
    >
      <strong>Spending guards</strong>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 4 }}>
        Before each request StudyOS estimates the worst case (estimated input + the full output allowance) and refuses
        if it could exceed a limit. Estimates come from reported tokens × list prices; your provider's billing page is
        authoritative, so set a limit there too.
      </p>
      <table className="usage-table">
        <thead>
          <tr>
            <th>Limit (USD)</th>
            <th>Anthropic</th>
            <th>OpenAI</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Per day</td>
            <td>{field("daily", "anthropic")}</td>
            <td>{field("daily", "openai")}</td>
          </tr>
          <tr>
            <td>Per month</td>
            <td>{field("monthly", "anthropic")}</td>
            <td>{field("monthly", "openai")}</td>
          </tr>
        </tbody>
      </table>
      <label className="field" style={{ maxWidth: 320, marginTop: 10 }}>
        <span>Max output tokens per reply (includes reasoning)</span>
        <input
          className="input tnum"
          type="number"
          min={256}
          max={64000}
          step={256}
          value={f.maxOutputTokens}
          onChange={(e) => setF({ ...f, maxOutputTokens: Number(e.target.value) })}
        />
      </label>
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn small primary" type="submit" disabled={save.isPending}>
          Save limits
        </button>
      </div>
    </form>
  );
}

function UsageTable({ usage }: { usage: ProviderUsage[] }) {
  const paid = usage.filter((u) => u.provider !== "ollama" || u.requests > 0);
  return (
    <div className="provider-card" style={{ marginTop: 14 }}>
      <strong>Usage and estimated cost</strong>
      {paid.length === 0 ? (
        <p className="faint" style={{ fontSize: 13, marginTop: 6 }}>
          No AI requests yet.
        </p>
      ) : (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Provider</th>
              <th className="num">Today</th>
              <th className="num">7 days</th>
              <th className="num">This month</th>
              <th className="num">All time</th>
              <th className="num">Requests</th>
              <th className="num">Tokens in / out</th>
            </tr>
          </thead>
          <tbody>
            {paid.map((u) => (
              <tr key={u.provider}>
                <td>{u.provider}</td>
                <td className="num">{formatUsd(u.today)}</td>
                <td className="num">{formatUsd(u.last7Days)}</td>
                <td className="num">{formatUsd(u.month)}</td>
                <td className="num">{formatUsd(u.allTime)}</td>
                <td className="num">{u.requests}</td>
                <td className="num">
                  {u.inputTokens.toLocaleString()} / {u.outputTokens.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function BackupNow() {
  const backup = useBackupNow();
  const toast = useToast();
  return (
    <button
      className="btn"
      disabled={backup.isPending}
      onClick={() =>
        backup.mutate(undefined, {
          onSuccess: (r) => toast(`Backed up and verified (${r.integrity}): data/backups/${r.file}`),
          onError: (e) => toast(errorMessage(e), "error"),
        })
      }
    >
      <DatabaseBackup size={15} /> Back up now
    </button>
  );
}
