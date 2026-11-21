/**
 * Provider-neutral AI interface. The tutor only talks to `ModelProvider`, so
 * Anthropic, OpenAI, a local Ollama model or anything else can be added or
 * swapped through configuration without touching the rest of the app.
 * Every provider supports the same tutoring modes because modes are expressed
 * purely in the system prompt + conversation built by `src/server/tutor.ts`.
 */
import type { ProviderId, TokenUsage } from "../../shared/models";

export interface ImageInput {
  /** e.g. image/png, image/jpeg, image/webp, image/gif */
  mime: string;
  /** base64 without a data: prefix */
  data: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  images?: ImageInput[];
}

export interface GenerateRequest {
  /** Provider's API model id, e.g. "claude-sonnet-5-5", "gpt-6.2-sol", "qwen3:8b". */
  model: string;
  /** Stable instructions (cacheable). */
  system: string;
  messages: ChatTurn[];
  /** Hard cap on output tokens for this request (includes reasoning/thinking tokens). */
  maxTokens: number;
}

export type StreamEvent =
  | { type: "text"; text: string }
  | {
      type: "done";
      stopReason: string;
      usage: TokenUsage;
      /** Model that actually served the request (may differ after a provider-side fallback). */
      model: string;
    };

export interface ProviderStatus {
  available: boolean;
  /** Human-readable reason when unavailable, e.g. "OPENAI_API_KEY is not set". Never contains secrets. */
  reason?: string;
}

export interface ModelProvider {
  id: ProviderId;
  label: string;
  /** True when inference runs on this computer (no data leaves it). */
  local: boolean;
  /** Plain-language description of where data goes, shown on the consent screen. */
  dataFlow: string;
  status(): Promise<ProviderStatus>;
  stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    /** Machine-readable code, e.g. "subscription_sharing_usage_limit_exceeded". */
    readonly code?: string,
  ) {
    super(message);
  }
}

export const NO_USAGE: TokenUsage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
