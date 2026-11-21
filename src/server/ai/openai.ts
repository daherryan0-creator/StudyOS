/**
 * OpenAI GPT-6.x via the Responses API (official `openai` SDK).
 * The key is read from OPENAI_API_KEY in the server environment (.env) —
 * never sent to the browser, stored in the database or logged.
 * Requests use `store: false` so OpenAI does not keep the response for later retrieval.
 */
import OpenAI from "openai";
import type { ChatTurn, GenerateRequest, ModelProvider, ProviderStatus, StreamEvent } from "./types";
import { ProviderError } from "./types";

export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface OpenAIConfig {
  apiKey?: string;
  effort: ReasoningEffort;
}

export function openaiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OpenAIConfig {
  const e = env.STUDYOS_OPENAI_REASONING_EFFORT;
  const allowed: ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
  return {
    apiKey: env.OPENAI_API_KEY?.trim() || undefined,
    effort: allowed.includes(e as ReasoningEffort) ? (e as ReasoningEffort) : "medium",
  };
}

/** Map neutral chat turns to Responses API input items. */
export function toResponsesInput(turns: ChatTurn[]): OpenAI.Responses.ResponseInputItem[] {
  return turns.map((t) => {
    if (t.role === "assistant") return { role: "assistant", content: t.content };
    if (!t.images?.length) return { role: "user", content: t.content };
    return {
      role: "user",
      content: [
        ...t.images.map(
          (img): OpenAI.Responses.ResponseInputImage => ({
            type: "input_image",
            detail: "high",
            image_url: `data:${img.mime};base64,${img.data}`,
          }),
        ),
        { type: "input_text", text: t.content },
      ],
    };
  });
}

export function createOpenAIProvider(config: OpenAIConfig): ModelProvider {
  const client = config.apiKey ? new OpenAI({ apiKey: config.apiKey, maxRetries: 2 }) : null;
  return {
    id: "openai",
    label: "OpenAI (GPT)",
    local: false,
    dataFlow:
      "Sent over HTTPS to OpenAI's Responses API: your message, the conversation so far, course context, and — only with your permission — excerpts from your imported materials and attached images. Whole files are never uploaded, and requests are sent with storage turned off (store: false). Billed per token to your OpenAI API account, separately from any ChatGPT subscription.",
    async status(): Promise<ProviderStatus> {
      return client ? { available: true } : { available: false, reason: "OPENAI_API_KEY is not set in StudyOS's .env file" };
    },
    async *stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      if (!client) throw new ProviderError("OPENAI_API_KEY is not set");
      try {
        const stream = await client.responses.create(
          {
            model: req.model,
            instructions: req.system,
            input: toResponsesInput(req.messages),
            max_output_tokens: req.maxTokens,
            reasoning: { effort: config.effort },
            store: false,
            stream: true,
          },
          { signal },
        );
        let final: OpenAI.Responses.Response | null = null;
        for await (const ev of stream) {
          if (ev.type === "response.output_text.delta") yield { type: "text", text: ev.delta };
          else if (ev.type === "response.completed" || ev.type === "response.incomplete") final = ev.response;
          else if (ev.type === "response.failed")
            throw new ProviderError(`OpenAI: ${ev.response.error?.message ?? "the response failed"}`);
          else if (ev.type === "error") throw new ProviderError(`OpenAI: ${ev.message}`);
        }
        if (final?.status === "incomplete" && final.incomplete_details?.reason === "max_output_tokens") {
          yield { type: "text", text: "\n\n_(Reply cut off at the per-request token limit set in Settings.)_" };
        }
        const u = final?.usage;
        const cached = u?.input_tokens_details?.cached_tokens ?? 0;
        const written = u?.input_tokens_details?.cache_write_tokens ?? 0;
        yield {
          type: "done",
          stopReason: final?.status ?? "completed",
          model: final?.model ?? req.model,
          usage: {
            // OpenAI's input_tokens includes cached and cache-written tokens; split them out for pricing.
            inputTokens: Math.max(0, (u?.input_tokens ?? 0) - cached - written),
            cacheReadTokens: cached,
            cacheWriteTokens: written,
            outputTokens: u?.output_tokens ?? 0,
          },
        };
      } catch (e) {
        if (e instanceof ProviderError) throw e;
        if (signal?.aborted) throw e; // user pressed Stop: not an API failure
        if (e instanceof OpenAI.AuthenticationError) throw new ProviderError("OpenAI rejected the API key (401). Check OPENAI_API_KEY in .env.");
        if (e instanceof OpenAI.PermissionDeniedError) throw new ProviderError("This OpenAI key can't use that model (403). Check your project's model access.");
        if (e instanceof OpenAI.NotFoundError) throw new ProviderError(`OpenAI doesn't recognise the model "${req.model}" for this key (404).`);
        if (e instanceof OpenAI.RateLimitError) throw new ProviderError("Rate limited or out of credit at OpenAI (429). Wait or check billing.", true);
        if (e instanceof OpenAI.BadRequestError) throw new ProviderError(`OpenAI rejected the request: ${e.message}`);
        if (e instanceof OpenAI.APIConnectionError) throw new ProviderError("Couldn't reach OpenAI. Check your internet connection.", true);
        if (e instanceof OpenAI.APIError) throw new ProviderError(`OpenAI API error ${e.status}: ${e.message}`, true);
        throw e;
      }
    },
  };
}
