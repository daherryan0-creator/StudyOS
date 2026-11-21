/**
 * Providers, the model catalog, the default model, and what the student has
 * consented to send to each provider. Settings live in the `settings` table.
 */
import { eq } from "drizzle-orm";
import type { AiConsentScope } from "../../shared/domain";
import { DEFAULT_MODEL_ID, MODEL_CATALOG, catalogModel, type CatalogModel } from "../../shared/models";
import type { DB } from "../db/client";
import { settings } from "../db/schema";
import { anthropicConfigFromEnv, createAnthropicProvider } from "./anthropic";
import { LOCAL_MODEL_ID, createOllamaProvider, ollamaConfigFromEnv } from "./ollama";
import { createOpenAIProvider, openaiConfigFromEnv } from "./openai";
import type { ModelProvider } from "./types";

export interface AiRegistry {
  providers: ModelProvider[];
  get(id: string): ModelProvider | undefined;
  /** Models offered in the picker (static catalog + the local model, if configured). */
  models(): Promise<CatalogModel[]>;
  /** Provider API model id for a catalog id (differs only for the local model). */
  apiModelId(catalogId: string): string;
}

export function createRegistry(providers: ModelProvider[], extraModels: CatalogModel[] = []): AiRegistry {
  return {
    providers,
    get: (id) => providers.find((p) => p.id === id),
    models: async () => [...MODEL_CATALOG.filter((m) => providers.some((p) => p.id === m.provider)), ...extraModels],
    apiModelId: (id) => id,
  };
}

export function registryFromEnv(env: NodeJS.ProcessEnv = process.env): AiRegistry {
  const ollama = createOllamaProvider(ollamaConfigFromEnv(env));
  const base = createRegistry([
    createAnthropicProvider(anthropicConfigFromEnv(env)),
    createOpenAIProvider(openaiConfigFromEnv(env)),
    ollama,
  ]);
  return {
    ...base,
    models: async () => [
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
    apiModelId: (id) => (id === LOCAL_MODEL_ID ? ollama.config.model : id),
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

export function getDefaultModelId(db: DB): string {
  return getSetting(db, "ai.defaultModel") ?? DEFAULT_MODEL_ID;
}
export function setDefaultModelId(db: DB, id: string) {
  setSetting(db, "ai.defaultModel", id);
}

export type Resolved =
  | { ok: true; model: CatalogModel; provider: ModelProvider; apiModel: string }
  | { ok: false; error: string };

/**
 * Resolve a conversation's model (or the default). Never silently switches to
 * another model/provider: if the chosen one isn't ready, say why.
 */
export async function resolveModel(db: DB, registry: AiRegistry, modelId: string | null): Promise<Resolved> {
  const id = modelId ?? getDefaultModelId(db);
  const model = (await registry.models()).find((m) => m.id === id) ?? catalogModel(id);
  if (!model) return { ok: false, error: `Unknown model "${id}". Pick another model in the chat header.` };
  const provider = registry.get(model.provider);
  if (!provider) return { ok: false, error: `${model.label} isn't available in this setup.` };
  const status = await provider.status();
  if (!status.available)
    return {
      ok: false,
      error: `${model.label} isn't connected: ${status.reason}. Pick another model in the chat header, or connect it in Settings → AI tutor.`,
    };
  return { ok: true, model, provider, apiModel: registry.apiModelId(model.id) };
}
