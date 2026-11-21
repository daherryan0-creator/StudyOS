/**
 * "Continue with ChatGPT": StudyOS's connection to the student's ChatGPT plan,
 * built on OpenAI's official Sign in with ChatGPT DevKit (vendored in ./devkit).
 *
 * - OAuth (PKCE + OIDC nonce) runs in this server process. The system browser
 *   opens auth.openai.com; the loopback callback listens on 127.0.0.1 only.
 * - Tokens are kept by the DevKit store, encrypted with a Keychain-held key
 *   (./keychain.ts), in an owner-only file outside the project folder. They are
 *   never returned by any route, logged, or written to the database.
 * - Requests go only to POST https://api.openai.com/v1/responses with
 *   store:false and stream:true, and the request fields the docs allow.
 * - Models are discovered per account (GET /v1/models) and cached in a
 *   non-secret models.json next to the credentials.
 * - No API key is involved, and nothing here buys credits or changes billing.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHATGPT_MODEL_PREFIX, type CatalogModel } from "../../../shared/models";
import { ProviderError, type ChatTurn, type GenerateRequest, type ModelProvider, type StreamEvent } from "../types";
import { ChatGPTError, createChatGPT } from "./devkit/index";
import type { ChatGPTClient, ChatGPTModel, CredentialEncryption, ResponseContentPart, ResponseInputMessage, SessionState } from "./devkit/types";
import { createKeychainEncryption } from "./keychain";

export const USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";

export interface ChatGPTConnectionConfig {
  storageDir: string;
  redirectPort: number;
  encryption?: CredentialEncryption;
  /** Injected in tests: a scripted DevKit-compatible client. */
  client?: ChatGPTClient;
}

export interface ChatGPTSafeState {
  status: SessionState["status"];
  sharing: boolean;
  account: { name?: string; email?: string } | null;
  error: { code: string; message: string } | null;
  models: { slug: string; displayName: string }[];
  modelsCheckedAt: string | null;
}

export interface ChatGPTConnection {
  provider: ModelProvider;
  state(): Promise<ChatGPTSafeState>;
  /** Starts sign-in in the background (opens the browser). Resolves immediately. */
  startSignIn(): Promise<ChatGPTSafeState>;
  cancelSignIn(): void;
  disconnect(): Promise<{ revoked: boolean }>;
  refreshModels(): Promise<ChatGPTSafeState>;
  catalog(): Promise<CatalogModel[]>;
}

/** Map provider-neutral turns to Responses input (instructions carry the system prompt). */
export function toChatGPTInput(turns: ChatTurn[]): ResponseInputMessage[] {
  return turns.map((t) => {
    if (t.role === "assistant" || !t.images?.length) return { role: t.role, content: t.content };
    const parts: ResponseContentPart[] = [
      ...t.images.map((img) => ({ type: "input_image" as const, detail: "high" as const, image_url: `data:${img.mime};base64,${img.data}` })),
      { type: "input_text", text: t.content },
    ];
    return { role: "user", content: parts };
  });
}

function safeError(e: unknown): { code: string; message: string } {
  if (e instanceof ChatGPTError) return { code: e.code, message: e.message };
  return { code: "connection_error", message: "The ChatGPT connection could not be completed. Try again." };
}

export function createChatGPTConnection(config: ChatGPTConnectionConfig): ChatGPTConnection {
  const client =
    config.client ??
    createChatGPT({
      appName: "StudyOS",
      appId: "studyos",
      redirectPort: config.redirectPort,
      storageDir: config.storageDir,
      credentialEncryption: config.encryption ?? createKeychainEncryption(),
      openBrowser: async (url) => {
        const target = new URL(url);
        if (target.origin !== "https://auth.openai.com") throw new Error("Unexpected sign-in destination");
        const { spawn } = await import("node:child_process");
        await new Promise<void>((resolve, reject) => {
          const child = spawn("open", [target.href], { stdio: "ignore", shell: false });
          child.once("error", reject);
          child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error("Browser could not be opened"))));
        });
      },
    });

  const modelsFile = join(config.storageDir, "models.json");
  let lastError: { code: string; message: string } | null = null;
  let signingIn = false;
  let cache: { models: ChatGPTModel[]; checkedAt: string | null } | undefined;

  async function loadCache() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(await readFile(modelsFile, "utf8")) as { models?: unknown; checkedAt?: unknown };
      const models = Array.isArray(raw.models)
        ? raw.models.filter(
            (m): m is ChatGPTModel =>
              !!m && typeof (m as ChatGPTModel).slug === "string" && typeof (m as ChatGPTModel).displayName === "string",
          )
        : [];
      // `??=`: a sign-in may have saved fresh models while this read was in flight.
      cache ??= { models, checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : null };
    } catch {
      cache ??= { models: [], checkedAt: null };
    }
    return cache;
  }
  async function saveCache(models: ChatGPTModel[]) {
    cache = { models, checkedAt: new Date().toISOString() };
    await mkdir(config.storageDir, { recursive: true, mode: 0o700 });
    const tmp = `${modelsFile}.tmp`;
    await writeFile(tmp, JSON.stringify(cache), { mode: 0o600 });
    await rename(tmp, modelsFile);
  }

  async function session(): Promise<SessionState> {
    try {
      return await client.getSession();
    } catch (e) {
      return { status: "reauth_required", sharing: false, error: { ...safeError(e), retryable: false } };
    }
  }

  async function state(): Promise<ChatGPTSafeState> {
    const s = await session();
    const c = await loadCache();
    return {
      status: signingIn ? "connecting" : s.status,
      sharing: s.sharing,
      account: s.identity ? { ...(s.identity.name ? { name: s.identity.name } : {}), ...(s.identity.email ? { email: s.identity.email } : {}) } : null,
      error: lastError ?? (s.error ? { code: s.error.code, message: s.error.message } : null),
      models: c.models.map((m) => ({ slug: m.slug, displayName: m.displayName })),
      modelsCheckedAt: c.checkedAt,
    };
  }

  async function refreshModels() {
    try {
      await saveCache(await client.listModels());
      lastError = null;
    } catch (e) {
      lastError = safeError(e);
    }
    return state();
  }

  const provider: ModelProvider = {
    id: "chatgpt",
    label: "ChatGPT plan",
    local: false,
    dataFlow:
      "Sent over HTTPS to OpenAI's Responses API, signed in as your ChatGPT account: your message, the conversation so far, course context, and — only with your permission — excerpts from your imported materials and attached images. Whole files are never uploaded, and requests are sent with storage turned off (store: false). Requests use your ChatGPT plan's included usage (on Plus, the 5-hour limit is shared with ChatGPT and other apps) — no API key and no StudyOS charges. OpenAI may also use available ChatGPT credits on your account; check Manage usage on chatgpt.com to control that.",
    async status() {
      if (signingIn) return { available: false, reason: "sign-in to ChatGPT is in progress" };
      const s = await session();
      if (s.status === "connected" && s.sharing) return { available: true };
      if (s.status === "connected") return { available: false, reason: "signed in, but ChatGPT plan usage wasn't granted — sign in again and allow it" };
      if (s.status === "reauth_required") return { available: false, reason: "your ChatGPT sign-in expired — use Continue with ChatGPT again" };
      return { available: false, reason: "not signed in — use Continue with ChatGPT in Settings" };
    },
    async *stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      // The plan-usage route rejects max_output_tokens, so the per-reply cap can't be sent.
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      let finished = false;
      let failure: unknown;
      let result: Awaited<ReturnType<ChatGPTClient["streamResponse"]>> | undefined;
      void client
        .streamResponse({
          model: req.model,
          instructions: req.system,
          input: toChatGPTInput(req.messages),
          ...(signal ? { signal } : {}),
          onDelta: (d) => {
            queue.push(d);
            wake?.();
          },
        })
        .then(
          (r) => (result = r),
          (e) => (failure = e),
        )
        .finally(() => {
          finished = true;
          wake?.();
        });
      for (;;) {
        while (queue.length) yield { type: "text", text: queue.shift()! };
        if (finished) break;
        await new Promise<void>((r) => (wake = r));
        wake = undefined;
      }
      if (failure !== undefined) {
        const e = safeError(failure);
        const retryable = failure instanceof ChatGPTError && failure.retryable;
        if (e.code === "sign_in_required" || e.code === "invalid_grant") lastError = e;
        throw new ProviderError(`ChatGPT: ${e.message}`, retryable, e.code);
      }
      const u = result?.usage;
      yield {
        type: "done",
        stopReason: "completed",
        model: result?.model ?? req.model,
        usage: { inputTokens: u?.inputTokens ?? 0, cacheReadTokens: u?.cachedInputTokens ?? 0, cacheWriteTokens: 0, outputTokens: u?.outputTokens ?? 0 },
      };
    },
  };

  return {
    provider,
    state,
    async startSignIn() {
      if (signingIn) return state();
      signingIn = true;
      lastError = null;
      void client
        .signIn()
        .then(async (s) => {
          signingIn = false;
          if (s.status === "connected" && s.sharing) await refreshModels();
        })
        .catch((e) => {
          signingIn = false;
          const err = safeError(e);
          lastError = err.code === "cancelled" ? null : err;
        });
      return state();
    },
    cancelSignIn() {
      client.cancelSignIn();
    },
    async disconnect() {
      try {
        await client.disconnect();
        lastError = null;
        return { revoked: true };
      } catch (e) {
        lastError = safeError(e);
        return { revoked: false };
      }
    },
    refreshModels,
    async catalog() {
      const c = await loadCache();
      return c.models.map((m) => ({
        id: `${CHATGPT_MODEL_PREFIX}${m.slug}`,
        provider: "chatgpt" as const,
        label: m.displayName,
        role: "ChatGPT plan",
        vision: true,
        price: null,
      }));
    },
  };
}
