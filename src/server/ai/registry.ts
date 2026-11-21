/**
 * Providers, the model catalog, the default model, and what the student has
 * consented to send to each provider. Settings live in the `settings` table.
 */
import { eq } from "drizzle-orm";
import type { AiConsentScope } from "../../shared/domain";
import {
  CHATGPT_MODEL_PREFIX,
  CHATGPT_USAGE_URL,
  DEFAULT_MODEL_ID,
  MODEL_CATALOG,
  PAID_API_PROVIDERS,
  catalogModel,
  type CatalogModel,
} from "../../shared/models";
import type { DB } from "../db/client";
import { settings } from "../db/schema";
import { anthropicConfigFromEnv, createAnthropicProvider } from "./anthropic";
import type { ChatGPTConnection } from "./chatgpt/connection";
import { LOCAL_MODEL_ID, createOllamaProvider, ollamaConfigFromEnv } from "./ollama";
import { createOpenAIProvider, openaiConfigFromEnv } from "./openai";
import type { ModelProvider } from "./types";

export interface AiRegistry {
  providers: ModelProvider[];
  get(id: string): ModelProvider | undefined;
  /** Models offered in the picker (static catalog + the local model, if configured). */
  models(): Promise<CatalogModel[]>;
  /** Provider API model id for a catalog id (differs for the local and ChatGPT-plan models). */
  apiModelId(catalogId: string): string;
  /** "Continue with ChatGPT" connection, when this setup has one. */
  chatgpt?: ChatGPTConnection;
}

const stripPrefix = (id: string) => (id.startsWith(CHATGPT_MODEL_PREFIX) ? id.slice(CHATGPT_MODEL_PREFIX.length) : id);

export function createRegistry(
  providers: ModelProvider[],
  extraModels: CatalogModel[] = [],
  chatgpt?: ChatGPTConnection,
): AiRegistry {
  const all = chatgpt ? [chatgpt.provider, ...providers] : providers;
  return {
    providers: all,
    get: (id) => all.find((p) => p.id === id),
    models: async () => [
      ...(chatgpt ? await chatgpt.catalog() : []),
      ...MODEL_CATALOG.filter((m) => all.some((p) => p.id === m.provider)),
      ...extraModels,
    ],
    apiModelId: stripPrefix,
    ...(chatgpt ? { chatgpt } : {}),
  };
}

export function registryFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { chatgpt?: ChatGPTConnection } = {}): AiRegistry {
  const ollama = createOllamaProvider(ollamaConfigFromEnv(env));
  const base = createRegistry(
    [createAnthropicProvider(anthropicConfigFromEnv(env)), createOpenAIProvider(openaiConfigFromEnv(env)), ollama],
    [],
    opts.chatgpt,
  );
  return {
    ...base,
    models: async () => [
      ...(opts.chatgpt ? await opts.chatgpt.catalog() : []),
      ...MODEL_CATALOG,
      {
        id: LOCAL_MODEL_ID,
        provider: "ollama",
        label: `Local: ${ollama.config.model}`,
        role: "Private, free, runs on this Mac",
        vision: await ollama.hasVision(),
        price: null,
      },
    ],
    apiModelId: (id) => (id === LOCAL_MODEL_ID ? ollama.config.model : stripPrefix(id)),
  };
}

function getSetting(db: DB, key: string): string | null {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}
function setSetting(db: DB, key: string, value: string | null) {
  if (value === null) {
    db.delete(settings).where(eq(settings.key, key)).run();
    return;
  }
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

// ------------------------------------------------------------------ consent

export type Consent = Partial<Record<AiConsentScope, boolean>> & { at?: string };

export function getConsent(db: DB, providerId: string): Consent {
  try {
    return JSON.parse(getSetting(db, `ai.consent.${providerId}`) ?? "{}") as Consent;
  } catch {
    return {};
  }
}
export function grantConsent(db: DB, providerId: string, scopes: AiConsentScope[], now: Date) {
  const c = getConsent(db, providerId);
  for (const s of scopes) c[s] = true;
  c.at = now.toISOString();
  setSetting(db, `ai.consent.${providerId}`, JSON.stringify(c));
}
export function revokeConsent(db: DB, providerId: string) {
  setSetting(db, `ai.consent.${providerId}`, null);
}

/** Local providers never need consent: nothing leaves the computer. */
export function missingConsent(db: DB, provider: ModelProvider, needed: AiConsentScope[]): AiConsentScope[] {
  if (provider.local) return [];
  const c = getConsent(db, provider.id);
  return needed.filter((s) => !c[s]);
}

// ------------------------------------------------------------------- models

// --------------------------------------------------- paid API billing switch

/** Per-token API billing (Anthropic / OpenAI keys) is OFF unless the student turns it on. */
export function isPaidApiEnabled(db: DB): boolean {
  return getSetting(db, "ai.paidApi") === "on";
}
export function setPaidApiEnabled(db: DB, on: boolean) {
  setSetting(db, "ai.paidApi", on ? "on" : null);
}
export const PAID_OFF_REASON = "paid API billing is turned off in StudyOS (Settings → AI tutor)";

// -------------------------------------------------------- ChatGPT plan limit

/** Set when ChatGPT reports the plan's usage limit; requests stay paused until the student resumes. */
export function getChatGPTLimit(db: DB): { at: string; message: string } | null {
  try {
    return JSON.parse(getSetting(db, "chatgpt.limit") ?? "null") as { at: string; message: string } | null;
  } catch {
    return null;
  }
}
export function setChatGPTLimit(db: DB, message: string, now: Date) {
  setSetting(db, "chatgpt.limit", JSON.stringify({ at: now.toISOString(), message }));
}
export function clearChatGPTLimit(db: DB) {
  setSetting(db, "chatgpt.limit", null);
}
export const chatGPTLimitMessage = () =>
  `You've reached your ChatGPT plan's usage limit, so StudyOS has paused ChatGPT requests (nothing more will be sent). Check when it resets at ${CHATGPT_USAGE_URL} — StudyOS doesn't guess the reset time. When usage is available again, press Resume in Settings → AI tutor, or switch to the free local model.`;

export function getDefaultModelId(db: DB): string | null {
  return getSetting(db, "ai.defaultModel");
}

/**
 * The model used when a conversation has none chosen: the student's choice if
 * set; otherwise the first model their ChatGPT plan offers; otherwise Claude
 * when paid API billing is on; otherwise the local model.
 */
export async function effectiveDefaultModelId(db: DB, registry: AiRegistry): Promise<string> {
  const chosen = getDefaultModelId(db);
  const models = await registry.models();
  if (chosen && models.some((m) => m.id === chosen)) return chosen;
  const plan = models.find((m) => m.provider === "chatgpt");
  if (plan) return plan.id;
  if (isPaidApiEnabled(db) && models.some((m) => m.id === DEFAULT_MODEL_ID)) return DEFAULT_MODEL_ID;
  return models.find((m) => m.id === LOCAL_MODEL_ID)?.id ?? DEFAULT_MODEL_ID;
}
export function setDefaultModelId(db: DB, id: string) {
  setSetting(db, "ai.defaultModel", id);
}

export type Resolved =
  | { ok: true; model: CatalogModel; provider: ModelProvider; apiModel: string }
  | { ok: false; error: string; status: 400 | 429 | 503 };

/**
 * Resolve a conversation's model (or the default). Never silently switches to
 * another model/provider: if the chosen one isn't ready, say why.
 */
export async function resolveModel(db: DB, registry: AiRegistry, modelId: string | null): Promise<Resolved> {
  const id = modelId ?? (await effectiveDefaultModelId(db, registry));
  const model = (await registry.models()).find((m) => m.id === id) ?? catalogModel(id);
  if (!model) {
    const plan = id.startsWith(CHATGPT_MODEL_PREFIX);
    return {
      ok: false,
      status: 400,
      error: plan
        ? `${id.slice(CHATGPT_MODEL_PREFIX.length)} isn't in your ChatGPT plan's model list. Refresh models in Settings → AI tutor, or pick another model in the chat header.`
        : `Unknown model "${id}". Pick another model in the chat header.`,
    };
  }
  const provider = registry.get(model.provider);
  if (!provider) return { ok: false, status: 503, error: `${model.label} isn't available in this setup.` };
  if (PAID_API_PROVIDERS.includes(provider.id) && !isPaidApiEnabled(db))
    return {
      ok: false,
      status: 503,
      error: `${model.label} isn't used: ${PAID_OFF_REASON}. Pick a ChatGPT plan model or the local model in the chat header.`,
    };
  if (provider.id === "chatgpt" && getChatGPTLimit(db)) return { ok: false, status: 429, error: chatGPTLimitMessage() };
  const status = await provider.status();
  if (!status.available)
    return {
      ok: false,
      status: 503,
      error: `${model.label} isn't connected: ${status.reason}. Pick another model in the chat header, or connect it in Settings → AI tutor.`,
    };
  return { ok: true, model, provider, apiModel: registry.apiModelId(model.id) };
}
