/**
 * "Continue with ChatGPT" — offline tests. The DevKit client is replaced by a
 * scripted fake (no network); the real vendored credential store is exercised
 * with an in-memory test key. Nothing here contacts OpenAI.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { AiStatus, ChatGPTStatus, Conversation, TutorStreamEvent } from "../src/shared/api";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import { createRegistry } from "../src/server/ai/registry";
import { createChatGPTConnection, toChatGPTInput, USAGE_LIMIT_CODE } from "../src/server/ai/chatgpt/connection";
import { ChatGPTError } from "../src/server/ai/chatgpt/devkit/errors";
import { ConnectionStore } from "../src/server/ai/chatgpt/devkit/storage";
import type { ChatGPTClient, SessionState, StreamResponseOptions } from "../src/server/ai/chatgpt/devkit/types";
import { createTestEncryption } from "../src/server/ai/chatgpt/keychain";
import type { ModelProvider, StreamEvent } from "../src/server/ai/types";

const NOW = new Date(2026, 10, 22, 12, 0, 0);
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// ------------------------------------------------------------ fake DevKit client
type StreamResult = { text: string; usage?: { inputTokens: number; cachedInputTokens: number; outputTokens: number }; model?: string };
let session: SessionState;
let calls: { signIn: number; listModels: number; stream: StreamResponseOptions[]; disconnect: number };
let streamBehaviour: (o: StreamResponseOptions) => Promise<StreamResult>;

const fakeClient: ChatGPTClient = {
  async signIn() {
    calls.signIn++;
    await new Promise((r) => setTimeout(r, 5));
    session = { status: "connected", sharing: true, profileId: "p1", profileLabel: "Connection 1", identity: { name: "Student", email: "student@example.com" } };
    return session;
  },
  cancelSignIn() {},
  getSession: async () => session,
  listProfiles: async () => [],
  selectProfile: async () => session,
  async listModels() {
    calls.listModels++;
    return [
      { slug: "gpt-plan-alpha", displayName: "Plan Alpha" },
      { slug: "gpt-plan-beta", displayName: "Plan Beta" },
    ];
  },
  subscribe: () => () => {},
  async disconnect() {
    calls.disconnect++;
    session = { status: "disconnected", sharing: false };
  },
  async streamResponse(o) {
    calls.stream.push(o);
    return streamBehaviour(o);
  },
};

const localProvider: ModelProvider = {
  id: "ollama",
  label: "Local",
  local: true,
  dataFlow: "local",
  status: async () => ({ available: true }),
  async *stream(req): AsyncIterable<StreamEvent> {
    yield { type: "text", text: `local reply (${req.messages.length} turns)` };
    yield { type: "done", stopReason: "end_turn", model: req.model, usage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 } };
  },
};

let app: ReturnType<typeof createApp>;

async function call<T = unknown>(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T, text };
}
async function send(convId: number, content: string) {
  const res = await app.request(`/api/conversations/${convId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (!res.headers.get("content-type")?.includes("text/event-stream"))
    return { status: res.status, json: (await res.json()) as { error: string }, events: [] as TutorStreamEvent[] };
  const events = (await res.text())
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as TutorStreamEvent);
  return { status: res.status, json: null, events };
}
async function signInAndWait() {
  expect((await call("POST", "/chatgpt/sign-in")).status).toBe(202);
  // Sign-in completes in the background; allow generous time on a busy machine.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const s = (await call<ChatGPTStatus>("GET", "/chatgpt/status")).data;
    if (s.status === "connected" && s.models.length) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("sign-in did not complete");
}

beforeEach(() => {
  session = { status: "disconnected", sharing: false };
  calls = { signIn: 0, listModels: 0, stream: [], disconnect: 0 };
  streamBehaviour = async (o) => {
    o.onDelta?.("The SI unit is ");
    o.onDelta?.("J kg⁻¹.");
    return { text: "The SI unit is J kg⁻¹.", usage: { inputTokens: 800, cachedInputTokens: 100, outputTokens: 40 }, model: "gpt-plan-alpha-2026" };
  };
  const db = openDatabase(":memory:");
  seedIfEmpty(db);
  ensureCambridgePapers(db);
  const chatgpt = createChatGPTConnection({ storageDir: tmp("studyos-gpt-"), redirectPort: 0, client: fakeClient });
  app = createApp({
    db,
    dataDir: tmp("studyos-gptdata-"),
    now: () => NOW,
    ai: createRegistry([localProvider], [{ id: "local", provider: "ollama", label: "Local test", role: "test", vision: false, price: null }], chatgpt),
  });
});

describe("Continue with ChatGPT", () => {
  it("makes no ChatGPT request before the student signs in", async () => {
    const s = (await call<AiStatus>("GET", "/ai/status")).data;
    expect(s.chatgpt?.status).toBe("disconnected");
    expect(s.models.some((m) => m.provider === "chatgpt")).toBe(false);
    expect(s.paidApiEnabled).toBe(false);
    expect(s.defaultModel).toBe("local");
    expect((await call("POST", "/chatgpt/models/refresh")).status).toBe(409);
    expect(calls).toEqual({ signIn: 0, listModels: 0, stream: [], disconnect: 0 });
  });

  it("signs in, discovers the account's models and defaults to one of them", async () => {
    const s = await signInAndWait();
    expect(calls.signIn).toBe(1);
    expect(calls.listModels).toBe(1);
    expect(s.sharing).toBe(true);
    expect(s.account).toEqual({ name: "Student", email: "student@example.com" });
    const status = (await call<AiStatus>("GET", "/ai/status")).data;
    const plan = status.models.filter((m) => m.provider === "chatgpt");
    expect(plan.map((m) => m.id)).toEqual(["chatgpt:gpt-plan-alpha", "chatgpt:gpt-plan-beta"]);
    expect(plan.every((m) => m.price === null && m.available)).toBe(true);
    expect(status.defaultModel).toBe("chatgpt:gpt-plan-alpha");
    expect(status.localOnly).toBe(false);
  });

  it("asks for consent, then tutors on the plan with history, model switching and zero cost", async () => {
    await signInAndWait();
    const conv = (await call<Conversation>("POST", "/conversations", { courseId: 7, mode: "explain" })).data;
    const first = await send(conv.id, "What is the SI unit of gravitational potential?");
    expect(first.status).toBe(409);
    expect(calls.stream).toHaveLength(0);
    await call("POST", "/ai/consent", { provider: "chatgpt", scopes: ["chat", "materials", "images"] });

    const r = await send(conv.id, "What is the SI unit of gravitational potential?");
    const done = r.events.find((e) => e.type === "done");
    if (done?.type !== "done") throw new Error(JSON.stringify(r));
    const req = calls.stream[0]!;
    expect(req.model).toBe("gpt-plan-alpha"); // catalog prefix stripped
    expect(req.instructions).toMatch(/Cambridge/);
    expect(Array.isArray(req.input)).toBe(true);
    expect(done.message.provider).toBe("chatgpt");
    expect(done.message.model).toBe("gpt-plan-alpha-2026");
    expect(done.message.costUsd).toBe(0);
    expect(done.message.inputTokens).toBe(800);
    expect(done.message.cacheReadTokens).toBe(100);
    expect(done.message.outputTokens).toBe(40);

    await send(conv.id, "And its dimensions?");
    expect((calls.stream[1]!.input as { role: string }[]).map((m) => m.role)).toEqual(["user", "assistant", "user"]);

    // Switch mid-chat to the free local model: history stays, ChatGPT isn't called.
    await call("PATCH", `/conversations/${conv.id}`, { model: "local" });
    const local = await send(conv.id, "Summarise");
    const ld = local.events.find((e) => e.type === "done");
    expect(ld?.type === "done" && ld.message.content).toMatch(/5 turns/);
    expect(calls.stream).toHaveLength(2);

    const usage = (await call<AiStatus>("GET", "/ai/status")).data.usage.find((u) => u.provider === "chatgpt");
    expect(usage?.requests).toBe(2);
    expect(usage?.allTime).toBe(0);
  });

  it("stops at the plan's usage limit, explains it, and waits for the student to resume", async () => {
    await signInAndWait();
    await call("POST", "/ai/consent", { provider: "chatgpt", scopes: ["chat"] });
    const conv = (await call<Conversation>("POST", "/conversations", { courseId: 7, mode: "explain", useMaterials: false })).data;
    streamBehaviour = async () => {
      throw new ChatGPTError(USAGE_LIMIT_CODE, "A ChatGPT sharing limit has been reached.", false, 429);
    };
    const r = await send(conv.id, "hi");
    const err = r.events.find((e) => e.type === "error");
    expect(err?.type === "error" && err.error).toMatch(/usage limit[\s\S]*paused[\s\S]*chatgpt\.com\/settings\/usage/);
    expect(calls.stream).toHaveLength(1);

    const blocked = await send(conv.id, "hello again");
    expect(blocked.status).toBe(429);
    expect(blocked.json?.error).toMatch(/doesn't guess the reset time/);
    expect(calls.stream).toHaveLength(1); // refused before sending
    expect((await call<AiStatus>("GET", "/ai/status")).data.chatgpt?.limit).not.toBeNull();

    streamBehaviour = async (o) => {
      o.onDelta?.("ok");
      return { text: "ok" };
    };
    await call("DELETE", "/chatgpt/limit");
    const ok = await send(conv.id, "hello again");
    expect(ok.events.some((e) => e.type === "done")).toBe(true);
    expect(calls.stream).toHaveLength(2);
  });

  it("never silently falls back to another model when ChatGPT is signed out", async () => {
    await signInAndWait();
    const conv = (await call<Conversation>("POST", "/conversations", { courseId: 7, model: "chatgpt:gpt-plan-beta" })).data;
    await call("POST", "/chatgpt/disconnect");
    expect(calls.disconnect).toBe(1);
    const r = await send(conv.id, "hi");
    expect(r.status).toBe(503);
    expect(r.json?.error).toMatch(/not signed in/);
    expect(calls.stream).toHaveLength(0);
  });

  it("maps images to input_image data URLs and keeps system text out of input", () => {
    const input = toChatGPTInput([
      { role: "user", content: "earlier" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "see photo", images: [{ mime: "image/png", data: "AAAA" }] },
    ]);
    expect(input).toEqual([
      { role: "user", content: "earlier" },
      { role: "assistant", content: "reply" },
      {
        role: "user",
        content: [
          { type: "input_image", detail: "high", image_url: "data:image/png;base64,AAAA" },
          { type: "input_text", text: "see photo" },
        ],
      },
    ]);
  });
});

describe("credential storage", () => {
  it("encrypts tokens at rest in owner-only files", async () => {
    const dir = tmp("studyos-store-");
    const store = new ConnectionStore(dir, createTestEncryption());
    await store.withLock(async () => {
      await store.getHostId();
      await store.write({
        version: 2,
        activeProfileId: "p1",
        pendingRegistrations: [],
        profiles: [
          {
            id: "p1",
            label: "Connection 1",
            version: 1,
            clientId: "oaiapp_test",
            status: "connected",
            scopes: ["chatgpt.tokens.use.direct"],
            savedAt: NOW.toISOString(),
            subject: "user-1",
            credentials: { accessToken: "ACCESS-TOKEN-SECRET", refreshToken: "REFRESH-TOKEN-SECRET", expiresAt: Date.now() + 3600_000 },
          },
        ],
      });
      expect((await store.read())?.profiles[0]?.credentials?.accessToken).toBe("ACCESS-TOKEN-SECRET");
    });
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/TOKEN-SECRET/);
      expect(statSync(join(dir, f)).mode & 0o077).toBe(0);
    }
    expect(statSync(dir).mode & 0o077).toBe(0);
  });

  it("status responses never contain token fields", async () => {
    await signInAndWait();
    const text = (await call("GET", "/ai/status")).text + (await call("GET", "/chatgpt/status")).text;
    expect(text).not.toMatch(/accessToken|refreshToken|id_token|access_token/i);
  });
});
