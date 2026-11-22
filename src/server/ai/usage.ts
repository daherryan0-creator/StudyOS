/**
 * Usage + cost ledger and spending guards. Costs are estimates computed from
 * the token counts each provider reports × the prices in shared/models.ts.
 * The provider's billing dashboard is authoritative; set a spend limit there too.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { addDays, todayISO } from "../../shared/domain";
import { costOf, type CatalogModel, type TokenUsage } from "../../shared/models";
import type { DB } from "../db/client";
import { aiUsage, settings } from "../db/schema";

export type AiPurpose = (typeof aiUsage.$inferInsert)["purpose"];

const providerLimits = z.object({
  anthropic: z.number().min(0).max(1000).nullable(),
  openai: z.number().min(0).max(1000).nullable(),
});
export const limitsSchema = z.object({
  /** Per-request cap on output tokens (includes reasoning/thinking). */
  maxOutputTokens: z.number().int().min(256).max(64_000),
  /** USD per provider per day / per calendar month; null = no StudyOS limit. */
  daily: providerLimits,
  monthly: providerLimits,
});
export type Limits = z.infer<typeof limitsSchema>;

export const DEFAULT_LIMITS: Limits = {
  maxOutputTokens: 8000,
  daily: { anthropic: 2, openai: 2 },
  monthly: { anthropic: 20, openai: 20 },
};

export function getLimits(db: DB): Limits {
  const raw = db.select().from(settings).where(eq(settings.key, "ai.limits")).get()?.value;
  if (!raw) return DEFAULT_LIMITS;
  const parsed = limitsSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : DEFAULT_LIMITS;
}

export function setLimits(db: DB, limits: Limits) {
  const value = JSON.stringify(limits);
  db.insert(settings).values({ key: "ai.limits", value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

export function recordUsage(
  db: DB,
  entry: {
    provider: string;
    model: string;
    purpose: AiPurpose;
    conversationId?: number | null;
    usage: TokenUsage;
    costUsd: number;
    now: Date;
  },
) {
  db.insert(aiUsage)
    .values({
      provider: entry.provider,
      model: entry.model,
      purpose: entry.purpose,
      conversationId: entry.conversationId ?? null,
      ...entry.usage,
      costUsd: entry.costUsd,
      date: todayISO(entry.now),
      createdAt: entry.now.toISOString(),
    })
    .run();
}

function spentSince(db: DB, provider: string, fromDate: string): number {
  return (
    db
      .select({ s: sql<number>`coalesce(sum(${aiUsage.costUsd}), 0)` })
      .from(aiUsage)
      .where(and(eq(aiUsage.provider, provider), gte(aiUsage.date, fromDate)))
      .get()?.s ?? 0
  );
}

const monthStart = (today: string) => `${today.slice(0, 7)}-01`;

/** Rough token estimate: ~3.5 characters per token, ~1,600 tokens per image. */
export function estimateInputTokens(chars: number, images: number) {
  return Math.ceil(chars / 3.5) + images * 1600;
}

/** Worst-case cost of a request: estimated input + the full output allowance. */
export function worstCaseCost(model: CatalogModel, inputTokens: number, maxOutputTokens: number) {
  return costOf(model.price, { inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: maxOutputTokens });
}

/** Returns a refusal message if this request could exceed a limit, else null. */
export function checkBudget(db: DB, model: CatalogModel, worstCase: number, today: string): string | null {
  if (!model.price || model.provider === "ollama") return null;
  const limits = getLimits(db);
  if (model.provider !== "anthropic" && model.provider !== "openai") return null;
  const p = model.provider;
  const day = limits.daily[p];
  const month = limits.monthly[p];
  const spentToday = spentSince(db, p, today);
  const spentMonth = spentSince(db, p, monthStart(today));
  const fmt = (x: number) => `$${x.toFixed(2)}`;
  if (day !== null && spentToday + worstCase > day)
    return `This could exceed your daily ${model.provider === "openai" ? "OpenAI" : "Anthropic"} limit (${fmt(spentToday)} of ${fmt(day)} used today; this request could cost up to ${fmt(worstCase)}). Raise the limit in Settings → AI tutor, or switch model.`;
  if (month !== null && spentMonth + worstCase > month)
    return `This could exceed your monthly ${model.provider === "openai" ? "OpenAI" : "Anthropic"} limit (${fmt(spentMonth)} of ${fmt(month)} used this month). Raise the limit in Settings → AI tutor, or switch model.`;
  return null;
}

export interface ProviderUsage {
  provider: string;
  today: number;
  last7Days: number;
  month: number;
  allTime: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export function usageSummary(db: DB, today: string): ProviderUsage[] {
  const rows = db
    .select({
      provider: aiUsage.provider,
      today: sql<number>`coalesce(sum(case when ${aiUsage.date} = ${today} then ${aiUsage.costUsd} end), 0)`,
      week: sql<number>`coalesce(sum(case when ${aiUsage.date} >= ${addDays(today, -6)} then ${aiUsage.costUsd} end), 0)`,
      month: sql<number>`coalesce(sum(case when ${aiUsage.date} >= ${monthStart(today)} then ${aiUsage.costUsd} end), 0)`,
      all: sql<number>`coalesce(sum(${aiUsage.costUsd}), 0)`,
      n: sql<number>`count(*)`,
      inTok: sql<number>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.cacheReadTokens} + ${aiUsage.cacheWriteTokens}), 0)`,
      outTok: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)`,
    })
    .from(aiUsage)
    .groupBy(aiUsage.provider)
    .all();
  return rows.map((r) => ({
    provider: r.provider,
    today: r.today,
    last7Days: r.week,
    month: r.month,
    allTime: r.all,
    requests: Number(r.n),
    inputTokens: Number(r.inTok),
    outputTokens: Number(r.outTok),
  }));
}
