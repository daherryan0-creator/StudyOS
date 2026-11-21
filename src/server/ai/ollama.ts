/**
 * Local models via Ollama (https://ollama.com), which serves an HTTP API on
 * this Mac (default http://127.0.0.1:11434). Nothing leaves the computer.
 */
import type { GenerateRequest, ModelProvider, ProviderStatus, StreamEvent } from "./types";
import { ProviderError } from "./types";

/** Catalog id for the local model (its real name comes from config). */
export const LOCAL_MODEL_ID = "local";

export interface OllamaConfig {
  host: string;
  model: string;
  /** Optional separate model used when images are attached (e.g. qwen2.5vl:7b). */
  visionModel?: string;
}

export function ollamaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OllamaConfig {
  return {
    host: (env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, ""),
    model: env.STUDYOS_OLLAMA_MODEL || "qwen3:8b",
    visionModel: env.STUDYOS_OLLAMA_VISION_MODEL || "qwen2.5vl:7b",
  };
}

function isLocalHost(url: string) {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function createOllamaProvider(config: OllamaConfig): ModelProvider & {
  config: OllamaConfig;
  hasVision(): Promise<boolean>;
} {
  const local = isLocalHost(config.host);
  async function installedModels(): Promise<string[] | null> {
    try {
      const res = await fetch(`${config.host}/api/tags`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return null;
      const data = (await res.json()) as { models?: { name: string }[] };
      return (data.models ?? []).map((m) => m.name);
    } catch {
      return null;
    }
  }
  const has = (list: string[], name?: string) =>
    !!name && list.some((m) => m === name || m === `${name}:latest` || m.split(":")[0] === name);

  return {
    config,
    async hasVision() {
      const models = await installedModels();
      return !!models && has(models, config.visionModel);
    },
    id: "ollama",
    label: "Local (Ollama)",
    local,
    dataFlow: local
      ? "Everything stays on this Mac: messages, excerpts and images are processed by the Ollama app running locally. Nothing is sent to the internet."
      : `Messages, excerpts and images are sent to the Ollama server at ${config.host}.`,
    async status(): Promise<ProviderStatus> {
      const models = await installedModels();
      if (models === null) return { available: false, reason: "Ollama isn't running on this Mac" };
      if (!has(models, config.model)) return { available: false, reason: `Model "${config.model}" isn't downloaded in Ollama yet` };
      return { available: true };
    },
    async *stream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const wantsVision = req.messages.some((m) => m.images?.length);
      const model = wantsVision && config.visionModel ? config.visionModel : config.model;
      let res: Response;
      try {
        res = await fetch(`${config.host}/api/chat`, {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: true,
            options: { num_ctx: 16384, num_predict: req.maxTokens },
            messages: [
              { role: "system", content: req.system },
              ...req.messages.map((m) => ({
                role: m.role,
                content: m.content,
                ...(m.images?.length ? { images: m.images.map((i) => i.data) } : {}),
              })),
            ],
          }),
        });
      } catch {
        throw new ProviderError("Couldn't reach Ollama. Is the Ollama app running?", true);
      }
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        throw new ProviderError(`Ollama error ${res.status}: ${text.slice(0, 200)}`);
      }
      const decoder = new TextDecoder();
      let buf = "";
      let inputTokens = 0;
      let outputTokens = 0;
      let inThink = false;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const msg = JSON.parse(line) as {
            message?: { content?: string };
            done?: boolean;
            prompt_eval_count?: number;
            eval_count?: number;
            error?: string;
          };
          if (msg.error) throw new ProviderError(`Ollama: ${msg.error}`);
          let text = msg.message?.content ?? "";
          // Some local models emit <think>…</think> reasoning; don't show it as the answer.
          if (text.includes("<think>")) inThink = true;
          if (inThink) {
            const end = text.indexOf("</think>");
            if (end < 0) continue;
            inThink = false;
            text = text.slice(end + "</think>".length);
          }
          if (text) yield { type: "text", text };
          if (msg.done) {
            inputTokens = msg.prompt_eval_count ?? 0;
            outputTokens = msg.eval_count ?? 0;
          }
        }
      }
      yield { type: "done", stopReason: "end_turn", model, usage: { inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens } };
    },
  };
}
