/**
 * Claude via the Anthropic API (official TypeScript SDK).
 * The key is read from ANTHROPIC_API_KEY in the server environment (.env) —
 * it is never sent to the browser or stored in the database.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn, GenerateRequest, ModelProvider, ProviderStatus, StreamEvent } from "./types";
import { ProviderError } from "./types";

export interface AnthropicConfig {
  apiKey?: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
}

export function anthropicConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AnthropicConfig {
  const effort = env.STUDYOS_ANTHROPIC_EFFORT;
  return {
    apiKey: env.ANTHROPIC_API_KEY || undefined,
    model: env.STUDYOS_ANTHROPIC_MODEL || "claude-opus-5-5",
    effort: effort === "low" || effort === "high" || effort === "xhigh" || effort === "max" ? effort : "medium",
  };
}

function toParam(turn: ChatTurn): Anthropic.Beta.BetaMessageParam {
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
}

export function createAnthropicProvider(config: AnthropicConfig): ModelProvider {
  const client = config.apiKey ? new Anthropic({ apiKey: config.apiKey, maxRetries: 2 }) : null;
  return {
    id: "anthropic",
    label: "Claude (Anthropic API)",
    local: false,
    dataFlow:
      "Your message, the conversation so far, the course context, and — only if you allow it — excerpts from your imported materials and attached images are sent over HTTPS to Anthropic's API to generate the reply. Usage is billed to your Anthropic API account (separate from a Claude subscription). Whole files are never uploaded; only the excerpts shown under each answer.",
    async status(): Promise<ProviderStatus> {
      if (!client) {
        return {
          available: false,
          reason: "ANTHROPIC_API_KEY is not set in StudyOS's .env file",
          model: config.model,
          vision: true,
        };
      }
      return { available: true, model: config.model, vision: true };
    },
    async *stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      if (!client) throw new ProviderError("ANTHROPIC_API_KEY is not set");
      try {
        const stream = client.beta.messages.stream(
          {
            model: config.model,
            max_tokens: req.maxTokens ?? 16000,
            // Stable system prompt first, cached; conversation history is cached automatically.
            system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
            cache_control: { type: "ephemeral" },
            messages: req.messages.map(toParam),
            output_config: { effort: config.effort },
            // If a safety classifier declines, retry on a suitable model inside the same call.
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
        if (final.stop_reason === "refusal") {
          yield { type: "text", text: "\n\n_The model declined to answer this request._" };
        }
        yield {
          type: "done",
          stopReason: final.stop_reason ?? "end_turn",
          model: final.model,
          usage: {
            inputTokens:
              final.usage.input_tokens +
              (final.usage.cache_read_input_tokens ?? 0) +
              (final.usage.cache_creation_input_tokens ?? 0),
            outputTokens: final.usage.output_tokens,
          },
        };
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new ProviderError("Anthropic rejected the API key (401). Check ANTHROPIC_API_KEY.");
        if (e instanceof Anthropic.PermissionDeniedError) throw new ProviderError("This API key isn't allowed to use that model (403).");
        if (e instanceof Anthropic.RateLimitError) throw new ProviderError("Rate limited by Anthropic. Wait a moment and try again.", true);
        if (e instanceof Anthropic.BadRequestError) throw new ProviderError(`Anthropic rejected the request: ${e.message}`);
        if (e instanceof Anthropic.APIConnectionError) throw new ProviderError("Couldn't reach Anthropic. Check your internet connection.", true);
        if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API error ${e.status}: ${e.message}`, true);
        throw e;
      }
    },
  };
}
