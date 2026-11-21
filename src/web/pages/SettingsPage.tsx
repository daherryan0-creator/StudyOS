import { DatabaseBackup, Download, ExternalLink, Globe, Lock, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import type { AiStatus, ChatGPTStatus, ProviderUsage, UsageLimits } from "@shared/api";
import { AI_CONSENT_SCOPES } from "@shared/domain";
import { PROVIDER_LABEL, formatUsd, type ProviderId } from "@shared/models";
import { Spinner, errorMessage, useToast } from "../components/ui";
import {
  useAiStatus,
  useBackupNow,
  useChatGPTCancel,
  useChatGPTDisconnect,
  useChatGPTRefreshModels,
  useChatGPTResume,
  useChatGPTSignIn,
  useCourses,
  useRevokeConsent,
  useSetDefaultModel,
  useSetLimits,
  useSetPaidApi,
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
        Use your ChatGPT plan, or the free local model. Each option works on its own. Paid API keys are switched off
        unless you turn them on below.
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
          {data.chatgpt && <ChatGPTCard gpt={data.chatgpt} consent={data.providers.find((p) => p.id === "chatgpt")} />}

          <label className="field" style={{ maxWidth: 420, marginTop: 14 }}>
            <span>Default model for new conversations and transcription</span>
            <select className="select" value={data.defaultModel} onChange={(e) => setDefault.mutate(e.target.value)}>
              {data.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.provider === "chatgpt" ? "ChatGPT · " : ""}
                  {m.label} · {m.role}
                  {m.available ? "" : " (not connected)"}
                </option>
              ))}
            </select>
            <small>
              {data.defaultModelChosen ? "" : "Chosen automatically until you pick one. "}You can switch model inside any
              conversation without losing its history.
            </small>
          </label>

          <PaidApiSwitch data={data} />

          <div className="provider-grid">
            {data.providers
              .filter((p) => p.id !== "chatgpt" && (data.paidApiEnabled || (p.id !== "anthropic" && p.id !== "openai")))
              .map((p) => (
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

          {data.paidApiEnabled && <LimitsForm limits={data.limits} />}
          <UsageTable usage={data.usage} />
        </>
      )}
    </section>
  );
}

function ChatGPTCard({ gpt, consent }: { gpt: ChatGPTStatus; consent?: AiStatus["providers"][number] }) {
  const signIn = useChatGPTSignIn();
  const cancel = useChatGPTCancel();
  const disconnect = useChatGPTDisconnect();
  const refresh = useChatGPTRefreshModels();
  const resume = useChatGPTResume();
  const revoke = useRevokeConsent();
  const toast = useToast();
  const connected = gpt.status === "connected";
  const fail = (e: unknown) => toast(errorMessage(e), "error");
  const [welcome, setWelcome] = useState(false);
  useEffect(() => {
    if (!connected || !gpt.sharing) return;
    try {
      if (!localStorage.getItem("studyos.chatgptWelcome")) {
        setWelcome(true);
        localStorage.setItem("studyos.chatgptWelcome", "1");
      }
    } catch {
      /* ignore */
    }
  }, [connected, gpt.sharing]);

  return (
    <div className="provider-card chatgpt-card" style={{ marginTop: 14 }}>
      <div className="btn-row" style={{ justifyContent: "space-between" }}>
        <strong className="btn-row" style={{ gap: 6 }}>
          <Globe size={14} /> ChatGPT plan
        </strong>
        <span className={connected && gpt.sharing ? "tag" : "tag warn"}>
          {gpt.status === "connecting"
            ? "Waiting for browser…"
            : connected
              ? gpt.sharing
                ? "Using ChatGPT plan"
                : "Plan usage not granted"
              : gpt.status === "reauth_required"
                ? "Sign in again"
                : "Not connected"}
        </span>
      </div>

      {welcome && (
        <div className="chatgpt-welcome" role="status">
          <strong>You're using your ChatGPT plan</strong>
          <p>
            Tutor replies now count against your ChatGPT plan's included usage. StudyOS adds no charges. Check or limit
            usage any time with Manage usage.
          </p>
          <button className="btn small" onClick={() => setWelcome(false)}>
            Got it
          </button>
        </div>
      )}

      {gpt.limit && (
        <div className="chatgpt-limit" role="alert">
          <p>{gpt.limit.message}</p>
          <div className="btn-row">
            <a className="btn small primary" href={gpt.usageUrl} target="_blank" rel="noopener noreferrer">
              Manage usage <ExternalLink size={13} />
            </a>
            <button className="btn small" onClick={() => resume.mutate(undefined, { onError: fail })}>
              Resume ChatGPT requests
            </button>
          </div>
        </div>
      )}

      {connected && gpt.account && (
        <p style={{ fontSize: 13, marginTop: 8 }}>
          Signed in as <strong>{gpt.account.name ?? gpt.account.email}</strong>
          {gpt.account.name && gpt.account.email && <span className="muted"> · {gpt.account.email}</span>}
        </p>
      )}

      {connected && (
        <p className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>
          Models on your plan:{" "}
          {gpt.models.length ? gpt.models.map((m) => m.displayName).join(" · ") : "none listed yet"}
          {gpt.modelsCheckedAt && <> (checked {new Date(gpt.modelsCheckedAt).toLocaleString()})</>}
        </p>
      )}

      {gpt.error && gpt.status !== "connecting" && (
        <p className="tag warn" style={{ height: "auto", padding: "6px 10px", marginTop: 8 }}>
          {gpt.error.message}
        </p>
      )}

      {!connected && (
        <div style={{ fontSize: 13, marginTop: 8 }}>
          <p>
            When you continue, your browser opens OpenAI's sign-in page. Sign in there and allow StudyOS to use your
            ChatGPT plan. No API key, password or payment is entered in StudyOS. After you approve, StudyOS:
          </p>
          <ul className="setup-steps">
            <li>gets a sign-in token that is encrypted with a key in your Mac's Keychain. It never reaches this page, the logs or Git;</li>
            <li>asks OpenAI which models your plan includes;</li>
            <li>
              sends tutor messages to OpenAI only after you allow it in the tutor. Excerpts from your materials and
              images each need their own permission. Requests are sent with storage off, and replies count against
              your ChatGPT plan's usage.
            </li>
          </ul>
          <p className="faint" style={{ fontSize: 12.5 }}>
            StudyOS never buys credits or changes your subscription. OpenAI may use ChatGPT credits already on your
            account once the plan limit is reached, so check Manage usage if you don't want that.
          </p>
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 10, flexWrap: "wrap" }}>
        {gpt.status === "connecting" ? (
          <button className="btn small" onClick={() => cancel.mutate(undefined, { onError: fail })}>
            Cancel sign-in
          </button>
        ) : !connected || !gpt.sharing ? (
          <button
            className="btn primary chatgpt-button"
            disabled={signIn.isPending}
            onClick={() =>
              signIn.mutate(undefined, {
                onSuccess: () => toast("Finish signing in in the browser window that just opened"),
                onError: fail,
              })
            }
          >
            Continue with ChatGPT
          </button>
        ) : (
          <>
            <button className="btn small" disabled={refresh.isPending} onClick={() => refresh.mutate(undefined, { onError: fail })}>
              <RefreshCw size={13} /> Refresh models
            </button>
            <button
              className="btn small ghost"
              onClick={() =>
                disconnect.mutate(undefined, {
                  onSuccess: (r) =>
                    toast(
                      r.revoked
                        ? "Signed out of ChatGPT on this Mac"
                        : "Removed from this Mac, but OpenAI didn't confirm the sign-out. Disconnect StudyOS in ChatGPT Settings too.",
                      r.revoked ? "info" : "error",
                    ),
                  onError: fail,
                })
              }
            >
              Sign out
            </button>
          </>
        )}
        <a className="btn small ghost" href={gpt.usageUrl} target="_blank" rel="noopener noreferrer">
          Manage usage <ExternalLink size={13} />
        </a>
      </div>

      {consent && AI_CONSENT_SCOPES.some((s) => consent.consent[s]) && (
        <div style={{ marginTop: 8, fontSize: 13 }}>
          <span className="muted">You've allowed: </span>
          {AI_CONSENT_SCOPES.filter((s) => consent.consent[s]).map((s) => SCOPE_LABEL[s]).join(", ")}
          <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => revoke.mutate("chatgpt")}>
            Withdraw
          </button>
        </div>
      )}
    </div>
  );
}

function PaidApiSwitch({ data }: { data: AiStatus }) {
  const set = useSetPaidApi();
  const toast = useToast();
  return (
    <div className="provider-card" style={{ marginTop: 14 }}>
      <div className="btn-row" style={{ justifyContent: "space-between" }}>
        <strong>Paid API keys (Anthropic, OpenAI)</strong>
        <label className="btn-row" style={{ gap: 6, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={data.paidApiEnabled}
            disabled={set.isPending}
            onChange={(e) => {
              const on = e.target.checked;
              set.mutate(on, {
                onSuccess: () => toast(on ? "Paid API keys turned on. Spending guards apply." : "Paid API keys turned off"),
                onError: (er) => toast(errorMessage(er), "error"),
              });
            }}
          />
          {data.paidApiEnabled ? "On" : "Off"}
        </label>
      </div>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 4 }}>
        Off by default. While off, StudyOS never sends a request billed per token, even if a key is in{" "}
        <code className="mono">.env</code>. Claude Pro/Max subscriptions can't power StudyOS: Anthropic only allows
        apps like this to use an API key, which is billed separately.
      </p>
    </div>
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
                <td>{PROVIDER_LABEL[u.provider as ProviderId] ?? u.provider}</td>
                {u.provider === "chatgpt" || u.provider === "ollama" ? (
                  <td className="num faint" colSpan={4}>
                    {u.provider === "chatgpt" ? "Included in your ChatGPT plan" : "Free, runs on this Mac"}
                  </td>
                ) : (
                  <>
                    <td className="num">{formatUsd(u.today)}</td>
                    <td className="num">{formatUsd(u.last7Days)}</td>
                    <td className="num">{formatUsd(u.month)}</td>
                    <td className="num">{formatUsd(u.allTime)}</td>
                  </>
                )}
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
