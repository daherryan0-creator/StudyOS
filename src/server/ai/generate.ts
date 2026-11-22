/**
 * One-shot AI generation for features other than the chat (revision notes,
 * flashcard suggestions). Applies the same guards as the tutor: the chosen or
 * default model only (never a silent fallback), recorded consent per scope, the
 * spending guard, the usage ledger and the ChatGPT plan-limit pause.
 */
import { HTTPException } from "hono/http-exception";
import type { ConsentRequired } from "../../shared/api";
import type { AiConsentScope } from "../../shared/domain";
import { costOf, type TokenUsage } from "../../shared/models";
import type { DB } from "../db/client";
import { USAGE_LIMIT_CODE } from "./chatgpt/connection";
import { chatGPTLimitMessage, missingConsent, resolveModel, setChatGPTLimit, type AiRegistry } from "./registry";
import { NO_USAGE, ProviderError } from "./types";
import { checkBudget, estimateInputTokens, getLimits, recordUsage, worstCaseCost, type AiPurpose } from "./usage";

export interface GenerateInput {
  /** Catalog model id, or null for the default model. */
  modelId: string | null;
  scopes: AiConsentScope[];
  system: string;
  user: string;
  purpose: AiPurpose;
}

export type GenerateResult =
  | { consent: ConsentRequired }
  | { text: string; provider: string; model: string; usage: TokenUsage; costUsd: number };

/**
 * Throws HTTPException for refusals (model unavailable 400/429/503, budget 402,
 * provider failure 502). Returns `{consent}` when the student must approve first.
 */
export async function generateOnce(
  ctx: { db: DB; ai: AiRegistry; now: () => Date; today: () => string },
  input: GenerateInput,
  signal?: AbortSignal,
): Promise<GenerateResult> {
  const { db, ai, now, today } = ctx;
  const resolved = await resolveModel(db, ai, input.modelId);
  if (!resolved.ok) throw new HTTPException(resolved.status, { message: resolved.error });
  const { provider, model: catalog, apiModel } = resolved;

  const missing = missingConsent(db, provider, input.scopes);
  if (missing.length)
    return {
      consent: {
        error: "Consent needed before sending this to the AI provider",
        consentRequired: { provider: provider.id, label: provider.label, scopes: missing, dataFlow: provider.dataFlow },
      },
    };

  const limits = getLimits(db);
  const worst = worstCaseCost(catalog, estimateInputTokens(input.system.length + input.user.length, 0), limits.maxOutputTokens);
  const over = checkBudget(db, catalog, worst, today());
  if (over) throw new HTTPException(402, { message: over });

  let text = "";
  let model = apiModel;
  let usage = NO_USAGE;
  try {
    for await (const ev of provider.stream(
      { model: apiModel, system: input.system, messages: [{ role: "user", content: input.user }], maxTokens: limits.maxOutputTokens },
      signal,
    )) {
      if (ev.type === "text") text += ev.text;
      else {
        usage = ev.usage;
        model = ev.model;
      }
    }
  } catch (e) {
    if (e instanceof ProviderError && e.code === USAGE_LIMIT_CODE) {
      const msg = chatGPTLimitMessage();
      setChatGPTLimit(db, msg, now());
      throw new HTTPException(429, { message: msg });
    }
    throw new HTTPException(502, { message: e instanceof ProviderError ? e.message : "The AI request failed" });
  }
  const costUsd = costOf(catalog.price, usage);
  recordUsage(db, { provider: provider.id, model, purpose: input.purpose, usage, costUsd, now: now() });
  return { text, provider: provider.id, model: catalog.label || model, usage, costUsd };
}
