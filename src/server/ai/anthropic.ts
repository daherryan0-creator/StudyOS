/**
 * Claude via the Anthropic API (official TypeScript SDK).
 * The key is read from ANTHROPIC_API_KEY in the server environment (.env) —
 * never sent to the browser, stored in the database or logged.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn, GenerateRequest, ModelProvider, ProviderStatus, StreamEvent } from "./types";
import { ProviderError } from "./types";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicConfig {
  apiKey?: string;
  effort: Effort;
}

export function anthropicConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AnthropicConfig {
  const e = env.STUDYOS_ANTHROPIC_EFFORT;
  return {
    apiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
    effort: e === "low" || e === "high" || e === "xhigh" || e === "max" ? e : "medium",
  };
}

export function toAnthropicMessages(turns: ChatTurn[]): Anthropic.Beta.BetaMessageParam[] {
  return turns.map((turn) => {
    if (!turn.images?.length) return { role: turn.role, content: turn.content };
    const blocks: Anthropic.Beta.BetaContentBlockParam[] = turn.images.map((img) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: img.mime as "image/png" | "image/jpeg" | "image/webp" | "image/gif",
        data: img.data,
      },
    }));
    blocks.push({ type: "text", text: turn.content });
    return { role: turn.role, content: blocks };
  });
}

export function createAnthropicProvider(config: AnthropicConfig): ModelProvider {
  const client = config.apiKey ? new Anthropic({ apiKey: config.apiKey, maxRetries: 2 }) : null;
  return {
    id: "anthropic",
    label: "Anthropic (Claude)",
    local: false,
    dataFlow:
      "Sent over HTTPS to Anthropic's API: your message, the conversation so far, course context, and — only with your permission — excerpts from your imported materials and attached images. Whole files are never uploaded. Billed per token to your Anthropic API account, separately from any Claude subscription.",
    async status(): Promise<ProviderStatus> {
      return client ? { available: true } : { available: false, reason: "ANTHROPIC_API_KEY is not set in StudyOS's .env file" };
    },
    async *stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      if (!client) throw new ProviderError("ANTHROPIC_API_KEY is not set");
      try {
        const stream = client.beta.messages.stream(
          {
            model: req.model,
            max_tokens: req.maxTokens,
            // Stable system prompt first and cached; conversation history cached automatically.
            system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
            cache_control: { type: "ephemeral" },
            messages: toAnthropicMessages(req.messages),
            output_config: { effort: config.effort },
            // If a safety classifier declines, the API retries on a suitable model within the same call.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { signal },
        );
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield { type: "text", text: event.delta.text };
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === "refusal") yield { type: "text", text: "\n\n_The model declined to answer this request._" };
        if (final.stop_reason === "max_tokens")
          yield { type: "text", text: "\n\n_(Reply cut off at the per-request token limit set in Settings.)_" };
        yield {
          type: "done",
          stopReason: final.stop_reason ?? "end_turn",
          model: final.model,
          usage: {
            inputTokens: final.usage.input_tokens,
            cacheReadTokens: final.usage.cache_read_input_tokens ?? 0,
            cacheWriteTokens: final.usage.cache_creation_input_tokens ?? 0,
            outputTokens: final.usage.output_tokens,
          },
        };
      } catch (e) {
        if (signal?.aborted) throw e; // user pressed Stop: not an API failure
        if (e instanceof Anthropic.AuthenticationError) throw new ProviderError("Anthropic rejected the API key (401). Check ANTHROPIC_API_KEY in .env.");
        if (e instanceof Anthropic.PermissionDeniedError) throw new ProviderError("This Anthropic key can't use that model (403).");
        if (e instanceof Anthropic.NotFoundError) throw new ProviderError(`Anthropic doesn't recognise the model "${req.model}" (404).`);
        if (e instanceof Anthropic.RateLimitError) throw new ProviderError("Rate limited or out of credit at Anthropic (429). Wait or check billing.", true);
        if (e instanceof Anthropic.BadRequestError) throw new ProviderError(`Anthropic rejected the request: ${e.message}`);
        if (e instanceof Anthropic.APIConnectionError) throw new ProviderError("Couldn't reach Anthropic. Check your internet connection.", true);
        if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API error ${e.status}: ${e.message}`, true);
        throw e;
      }
    },
  };
}
