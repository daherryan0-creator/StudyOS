/**
 * Which AI providers exist, which one is active, and what the student has
 * consented to send to each. Settings live in the `settings` table.
 */
import { eq } from "drizzle-orm";
import type { AiConsentScope } from "../../shared/domain";
import type { DB } from "../db/client";
import { settings } from "../db/schema";
import { anthropicConfigFromEnv, createAnthropicProvider } from "./anthropic";
import { createOllamaProvider, ollamaConfigFromEnv } from "./ollama";
import type { ModelProvider } from "./types";

export interface AiRegistry {
  providers: ModelProvider[];
  get(id: string): ModelProvider | undefined;
}

export function createRegistry(providers: ModelProvider[]): AiRegistry {
  return { providers, get: (id) => providers.find((p) => p.id === id) };
}

export function registryFromEnv(env: NodeJS.ProcessEnv = process.env): AiRegistry {
  return createRegistry([
    createAnthropicProvider(anthropicConfigFromEnv(env)),
    createOllamaProvider(ollamaConfigFromEnv(env)),
  ]);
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

export function getActiveProviderId(db: DB): string | null {
  return getSetting(db, "ai.provider");
}
export function setActiveProviderId(db: DB, id: string) {
  setSetting(db, "ai.provider", id);
}

/**
 * The provider the student chose (only if it is available — never silently
 * switch to a different provider, which could change where data goes).
 * With no choice yet: prefer an available local provider, then any available one.
 */
export async function resolveProvider(db: DB, registry: AiRegistry): Promise<ModelProvider | null> {
  const chosen = getActiveProviderId(db);
  if (chosen) {
    const p = registry.get(chosen);
    return p && (await p.status()).available ? p : null;
  }
  const ordered = [...registry.providers.filter((p) => p.local), ...registry.providers.filter((p) => !p.local)];
  for (const p of ordered) if ((await p.status()).available) return p;
  return null;
}
