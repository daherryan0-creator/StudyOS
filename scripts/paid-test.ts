/**
 * PAID connection test — run only when you have approved it:
 *
 *   npm run paid-test            (StudyOS must be running: npm run dev)
 *
 * For each AI provider that has a key configured, sends ONE short question to
 * one model through the normal StudyOS tutor pipeline (so consent, spending
 * guards and usage tracking all apply), then reports the model that answered,
 * tokens, estimated cost, and whether the conversation persisted.
 *
 * It never grants consent: allow each provider in the app first (Settings or the
 * first chat message). Expected cost: well under $0.05 in total.
 */
import type { AiStatus, Conversation, TutorStreamEvent } from "../src/shared/api";

const BASE = process.env.STUDYOS_URL ?? "http://127.0.0.1:5173/api";
const TESTS: { provider: string; model: string }[] = [
  { provider: "anthropic", model: "claude-sonnet-5-5" },
  { provider: "openai", model: "gpt-6.2-sol" },
];
const QUESTION = "In one sentence: what is the SI unit of gravitational potential?";

async function json<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as T };
}

async function main() {
  const status = (await json<AiStatus>("GET", "/ai/status")).data;
  if (!status) throw new Error(`StudyOS isn't reachable at ${BASE}. Start it with npm run dev.`);
  const course = 7; // Cambridge Physics 9702
  let ran = 0;
  for (const t of TESTS) {
    const p = status.providers.find((x) => x.id === t.provider);
    if (!p?.available) {
      console.log(`- ${t.model}: skipped (${p?.reason ?? "provider not configured"})`);
      continue;
    }
    if (!p.consent.chat) {
      console.log(`- ${t.model}: skipped — you haven't allowed ${p.label} yet. Send a message in the app and approve it, then rerun.`);
      continue;
    }
    ran++;
    const conv = (
      await json<Conversation>("POST", "/conversations", {
        courseId: course,
        mode: "explain",
        title: `Connection test · ${t.model}`,
        model: t.model,
        useMaterials: false,
      })
    ).data;
    const res = await fetch(`${BASE}/conversations/${conv.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: QUESTION }),
    });
    if (!res.headers.get("content-type")?.includes("text/event-stream")) {
      console.log(`- ${t.model}: refused before sending (${res.status}): ${((await res.json()) as { error: string }).error}`);
      continue;
    }
    const events = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as TutorStreamEvent);
    const err = events.find((e) => e.type === "error");
    const done = events.find((e) => e.type === "done");
    if (err?.type === "error" || done?.type !== "done") {
      console.log(`- ${t.model}: FAILED — ${err?.type === "error" ? err.error : "no reply"}`);
      continue;
    }
    const m = done.message;
    const saved = (await json<Conversation>("GET", `/conversations/${conv.id}`)).data;
    const persisted = saved.messages.length === 2 && saved.messages[1]!.id === m.id && saved.messages[1]!.content === m.content;
    console.log(`- requested ${t.model} → answered by ${m.model}`);
    console.log(`    reply: ${m.content.replace(/\s+/g, " ").slice(0, 160)}`);
    console.log(
      `    tokens: ${m.inputTokens} in (+${m.cacheReadTokens} cached, +${m.cacheWriteTokens} cache-write) / ${m.outputTokens} out (incl. reasoning)`,
    );
    console.log(`    estimated cost: $${m.costUsd.toFixed(5)}`);
    console.log(`    conversation #${conv.id} persisted: ${persisted ? "yes" : "NO"}`);
  }
  if (!ran) console.log("No configured provider with consent — nothing was sent, nothing was billed.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
