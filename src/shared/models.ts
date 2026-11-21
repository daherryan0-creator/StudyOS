/**
 * Models offered in the StudyOS model picker, with standard API prices in USD
 * per 1M tokens. Verified 2026-11-21 against Anthropic's model reference and
 * OpenAI's model/pricing pages (developers.openai.com/api/docs/models/gpt-6.2-*).
 * Update prices here when providers change them; cost tracking is an estimate
 * computed from the token counts each API reports — the provider's own billing
 * dashboard is authoritative.
 */

export const PROVIDER_IDS = ["chatgpt", "anthropic", "openai", "ollama"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABEL: Record<ProviderId, string> = {
  chatgpt: "ChatGPT plan",
  anthropic: "Anthropic API (Claude)",
  openai: "OpenAI API (GPT)",
  ollama: "Local (Ollama)",
};

export interface ModelPrice {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  /** Above this many input tokens a long-context rate applies (OpenAI). */
  longContextThreshold?: number;
  longContext?: { input: number; cachedInput: number; output: number };
}

export interface CatalogModel {
  /** API model id sent to the provider. */
  id: string;
  provider: ProviderId;
  label: string;
  role: string;
  vision: boolean;
  price: ModelPrice | null;
}

export const DEFAULT_MODEL_ID = "claude-sonnet-5-5";

/**
 * Models served through "Continue with ChatGPT" are discovered per account
 * (GET /v1/models) and get catalog ids "chatgpt:<slug>". They run on the
 * student's ChatGPT plan usage, so they have no per-token price here.
 */
export const CHATGPT_MODEL_PREFIX = "chatgpt:";
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
export const isChatGPTModel = (id: string | null | undefined) => !!id?.startsWith(CHATGPT_MODEL_PREFIX);

/** Providers billed per token through an API key (off unless the student turns them on). */
export const PAID_API_PROVIDERS: ProviderId[] = ["anthropic", "openai"];

export const MODEL_CATALOG: CatalogModel[] = [
  {
    id: "claude-sonnet-5-5",
    provider: "anthropic",
    label: "Claude Sonnet 5.5",
    role: "Default",
    vision: true,
    // Cache writes (5-minute) cost 1.25× input; cache reads $0.10.
    price: { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  },
  {
    id: "gpt-6.2-sol",
    provider: "openai",
    label: "GPT-6.2 Sol",
    role: "Everyday tutoring",
    vision: true,
    price: {
      input: 2,
      cachedInput: 0.1,
      cacheWrite: 2.5,
      output: 10,
      longContextThreshold: 272_000,
      longContext: { input: 4, cachedInput: 0.2, output: 15 },
    },
  },
  {
    id: "gpt-6.2-astra",
    provider: "openai",
    label: "GPT-6.2 Astra",
    role: "Advanced reasoning",
    vision: true,
    price: {
      input: 8,
      cachedInput: 0.4,
      cacheWrite: 10,
      output: 40,
      longContextThreshold: 272_000,
      longContext: { input: 16, cachedInput: 0.8, output: 60 },
    },
  },
];

export function catalogModel(id: string | null | undefined): CatalogModel | undefined {
  return MODEL_CATALOG.find((m) => m.id === id);
}

export interface TokenUsage {
  /** Uncached input tokens. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Includes reasoning/thinking tokens (billed as output by both providers). */
  outputTokens: number;
}

/** Estimated USD cost of one request. Local/unknown models cost 0. */
export function costOf(price: ModelPrice | null | undefined, u: TokenUsage): number {
  if (!price) return 0;
  const totalIn = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const long = price.longContextThreshold && price.longContext && totalIn > price.longContextThreshold;
  const p = long ? { ...price, ...price.longContext!, cacheWrite: price.cacheWrite * 2 } : price;
  return (
    (u.inputTokens * p.input +
      u.cacheReadTokens * p.cachedInput +
      u.cacheWriteTokens * p.cacheWrite +
      u.outputTokens * p.output) /
    1_000_000
  );
}

export function formatUsd(x: number): string {
  if (x === 0) return "$0";
  if (x < 0.01) return `$${x.toFixed(4)}`;
  return `$${x.toFixed(x < 1 ? 3 : 2)}`;
}
