/**
 * Provider-neutral AI interface. The tutor only talks to `ModelProvider`, so a
 * provider (Anthropic, a local Ollama model, or anything else) can be swapped
 * through configuration without touching the rest of the app.
 */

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
  /** Stable instructions (cacheable). */
  system: string;
  messages: ChatTurn[];
  maxTokens?: number;
}

export type StreamEvent =
  | { type: "text"; text: string }
  | {
      type: "done";
      stopReason: string;
      usage: { inputTokens: number; outputTokens: number };
      model: string;
    };

export interface ProviderStatus {
  available: boolean;
  /** Human-readable reason when unavailable, e.g. "ANTHROPIC_API_KEY is not set". */
  reason?: string;
  model: string;
  vision: boolean;
}

export interface ModelProvider {
  /** Stable id used in settings and consent records, e.g. "anthropic", "ollama". */
  id: string;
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
  ) {
    super(message);
  }
}
