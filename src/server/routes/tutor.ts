/** AI providers, consent, tutor conversations and streaming replies. */
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { readFileSync } from "node:fs";
import type {
  AiStatus,
  ChatMessage,
  Conversation,
  ConversationSummary,
  Mistake,
  RetrievedSource,
  TutorStreamEvent,
} from "../../shared/api";
import {
  consentSchema,
  conversationCreateSchema,
  conversationUpdateSchema,
  defaultModelSchema,
  nextReviewDate,
  sendMessageSchema,
  type AiConsentScope,
} from "../../shared/domain";
import { CHATGPT_USAGE_URL, PAID_API_PROVIDERS, costOf } from "../../shared/models";
import { z } from "zod";
import type { DB } from "../db/client";
import { chapters, conversations, courses, documents, messages, mistakes, solveAttempts, topics } from "../db/schema";
import { HINT_INSTRUCTION } from "../../shared/solve";
import { extractReferenceTags, streamSafeText } from "../verify/answers";
import { storeReferences } from "./solve";
import { body, idParam, notFound, type RouteContext } from "../http";
import { USAGE_LIMIT_CODE } from "../ai/chatgpt/connection";
import {
  PAID_OFF_REASON,
  chatGPTLimitMessage,
  clearChatGPTLimit,
  effectiveDefaultModelId,
  getChatGPTLimit,
  getConsent,
  getDefaultModelId,
  grantConsent,
  isPaidApiEnabled,
  missingConsent,
  resolveModel,
  revokeConsent,
  setChatGPTLimit,
  setDefaultModelId,
  setPaidApiEnabled,
} from "../ai/registry";
import { NO_USAGE, ProviderError, type ImageInput } from "../ai/types";
import {
  checkBudget,
  estimateInputTokens,
  getLimits,
  limitsSchema,
  recordUsage,
  setLimits,
  usageSummary,
  worstCaseCost,
} from "../ai/usage";
import { storedPath } from "../materials/store";
import { courseRef, logActivity } from "../services";
import {
  buildSystemPrompt,
  formatSourcesBlock,
  historyTurns,
  imageDocuments,
  matchTopic,
  mistakeKey,
  postProcess,
  retrieveSources,
} from "../tutor";
import { mistakeRows } from "./mistakes";

const VISION_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function toChatMessage(db: DB, m: typeof messages.$inferSelect): ChatMessage {
  const ids = JSON.parse(m.attachments) as number[];
  const docs = ids.length
    ? db.select({ id: documents.id, title: documents.title }).from(documents).where(inArray(documents.id, ids)).all()
    : [];
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    mode: m.mode,
    attachments: docs.map((d) => ({ ...d, fileUrl: `/api/documents/${d.id}/file` })),
    sources: JSON.parse(m.sources) as RetrievedSource[],
    cited: JSON.parse(m.cited) as number[],
    grounding: m.grounding,
    provider: m.provider,
    model: m.model,
    inputTokens: m.inputTokens,
    cacheReadTokens: m.cacheReadTokens,
    cacheWriteTokens: m.cacheWriteTokens,
    outputTokens: m.outputTokens,
    costUsd: m.costUsd,
    status: m.status,
    error: m.error,
    createdAt: m.createdAt,
  };
}

function conversationSummaries(db: DB, where?: ReturnType<typeof eq>): ConversationSummary[] {
  const rows = db
    .select({
      c: conversations,
      course: courses,
      chapterTitle: chapters.title,
      topicTitle: topics.title,
      n: sql<number>`(select count(*) from messages m where m.conversation_id = ${conversations.id})`,
      cost: sql<number>`(select coalesce(sum(m.cost_usd), 0) from messages m where m.conversation_id = ${conversations.id})`,
    })
    .from(conversations)
    .innerJoin(courses, eq(courses.id, conversations.courseId))
    .leftJoin(chapters, eq(chapters.id, conversations.chapterId))
    .leftJoin(topics, eq(topics.id, conversations.topicId))
    .where(where)
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .all();
  return rows.map(({ c, course, chapterTitle, topicTitle, n, cost }) => ({
    id: c.id,
    course: courseRef(course),
    chapter: c.chapterId && chapterTitle ? { id: c.chapterId, title: chapterTitle } : null,
    topic: c.topicId && topicTitle ? { id: c.topicId, title: topicTitle } : null,
    mode: c.mode,
    title: c.title,
    useMaterials: c.useMaterials,
    model: c.model,
    messageCount: Number(n),
    costUsd: Number(cost),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));
}

function conversationDetail(db: DB, id: number): Conversation | null {
  const summary = conversationSummaries(db, eq(conversations.id, id))[0];
  if (!summary) return null;
  const rows = db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.id)).all();
  const materialsCount = db
    .select({ n: sql<number>`count(*)` })
    .from(documents)
    .where(
      or(
        eq(documents.courseId, summary.course.id),
        sql`${documents.id} in (select document_id from document_course_links where course_id = ${summary.course.id})`,
      ),
    )
    .get()!.n;
  return {
    ...summary,
    curriculum: summary.course.curriculum,
    materialsCount: Number(materialsCount),
    messages: rows.map((m) => toChatMessage(db, m)),
  };
}

export function registerTutorRoutes(app: Hono, ctx: RouteContext) {
  const { db, dataDir, ai, now, today } = ctx;

  // -------------------------------------------------------------- providers
  const chatgptStatus = async () => {
    if (!ai.chatgpt) return null;
    return { ...(await ai.chatgpt.state()), limit: getChatGPTLimit(db), usageUrl: CHATGPT_USAGE_URL };
  };

  app.get("/ai/status", async (c) => {
    const paidOn = isPaidApiEnabled(db);
    const providers = await Promise.all(
      ai.providers.map(async (p) => {
        const s = await p.status();
        const paidOff = PAID_API_PROVIDERS.includes(p.id) && !paidOn;
        return {
          id: p.id,
          label: p.label,
          local: p.local,
          available: s.available && !paidOff,
          reason: paidOff ? (s.available ? `key configured, but ${PAID_OFF_REASON}` : s.reason) : s.reason,
          dataFlow: p.dataFlow,
          consent: getConsent(db, p.id),
        };
      }),
    );
    const models = (await ai.models()).map((m) => {
      const p = providers.find((x) => x.id === m.provider);
      return { ...m, available: !!p?.available, reason: p?.available ? undefined : p?.reason };
    });
    return c.json({
      providers,
      models,
      defaultModel: await effectiveDefaultModelId(db, ai),
      defaultModelChosen: getDefaultModelId(db) !== null,
      paidApiEnabled: paidOn,
      chatgpt: await chatgptStatus(),
      localOnly: !providers.some((p) => p.available),
      limits: getLimits(db),
      usage: usageSummary(db, today()),
    } satisfies AiStatus);
  });

  app.put("/ai/default-model", async (c) => {
    const { model } = await body(c.req, defaultModelSchema);
    if (!(await ai.models()).some((m) => m.id === model)) throw new HTTPException(400, { message: "Unknown model" });
    setDefaultModelId(db, model);
    return c.json({ ok: true });
  });

  app.put("/ai/paid-api", async (c) => {
    const { enabled } = await body(c.req, z.object({ enabled: z.boolean() }));
    setPaidApiEnabled(db, enabled);
    return c.json({ enabled: isPaidApiEnabled(db) });
  });

  // ------------------------------------------------- Continue with ChatGPT
  // Nothing is sent to OpenAI until the student presses "Continue with ChatGPT".
  const requireChatGPT = () => {
    if (!ai.chatgpt) throw new HTTPException(503, { message: "ChatGPT sign-in isn't available in this setup" });
    return ai.chatgpt;
  };
  app.get("/chatgpt/status", async (c) => {
    requireChatGPT();
    return c.json(await chatgptStatus());
  });
  app.post("/chatgpt/sign-in", async (c) => {
    await requireChatGPT().startSignIn();
    return c.json(await chatgptStatus(), 202);
  });
  app.post("/chatgpt/cancel", async (c) => {
    requireChatGPT().cancelSignIn();
    return c.json(await chatgptStatus());
  });
  app.post("/chatgpt/disconnect", async (c) => {
    const { revoked } = await requireChatGPT().disconnect();
    return c.json({ revoked, status: await chatgptStatus() });
  });
  app.post("/chatgpt/models/refresh", async (c) => {
    const gpt = requireChatGPT();
    if (!(await gpt.provider.status()).available) throw new HTTPException(409, { message: "Sign in with ChatGPT first" });
    await gpt.refreshModels();
    return c.json(await chatgptStatus());
  });
  app.delete("/chatgpt/limit", async (c) => {
    clearChatGPTLimit(db);
    return c.json(await chatgptStatus());
  });

  app.put("/ai/limits", async (c) => {
    const limits = await body(c.req, limitsSchema);
    setLimits(db, limits);
    return c.json(getLimits(db));
  });

  app.post("/ai/consent", async (c) => {
    const { provider, scopes } = await body(c.req, consentSchema);
    if (!ai.get(provider)) throw new HTTPException(400, { message: "Unknown provider" });
    grantConsent(db, provider, scopes, now());
    return c.json(getConsent(db, provider));
  });

  app.delete("/ai/consent/:provider", (c) => {
    revokeConsent(db, c.req.param("provider"));
    return c.body(null, 204);
  });

  // ---------------------------------------------------------- conversations
  app.get("/conversations", (c) => {
    const courseId = Number(c.req.query("courseId"));
    return c.json(
      conversationSummaries(db, Number.isInteger(courseId) && courseId > 0 ? eq(conversations.courseId, courseId) : undefined),
    );
  });

  app.post("/conversations", async (c) => {
    const input = await body(c.req, conversationCreateSchema);
    if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, input.courseId)).get()) notFound("Course");
    if (input.topicId) {
      const t = db
        .select({ courseId: chapters.courseId, chapterId: topics.chapterId })
        .from(topics)
        .innerJoin(chapters, eq(chapters.id, topics.chapterId))
        .where(eq(topics.id, input.topicId))
        .get();
      if (!t || t.courseId !== input.courseId) throw new HTTPException(400, { message: "Topic doesn't belong to that course" });
      input.chapterId ??= t.chapterId;
    }
    if (input.chapterId) {
      const ch = db.select({ c: chapters.courseId }).from(chapters).where(eq(chapters.id, input.chapterId)).get();
      if (!ch || ch.c !== input.courseId) throw new HTTPException(400, { message: "Chapter doesn't belong to that course" });
    }
    const stamp = now().toISOString();
    const [row] = db
      .insert(conversations)
      .values({
        courseId: input.courseId,
        chapterId: input.chapterId ?? null,
        topicId: input.topicId ?? null,
        mode: input.mode,
        title: input.title || "New conversation",
        useMaterials: input.useMaterials ?? true,
        model: input.model ?? null,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: conversations.id })
      .all();
    return c.json(conversationDetail(db, row!.id), 201);
  });

  app.get("/conversations/:id", (c) => {
    const d = conversationDetail(db, idParam(c.req.param("id")));
    return d ? c.json(d) : notFound("Conversation");
  });

  app.patch("/conversations/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, conversationUpdateSchema);
    if (input.model && !(await ai.models()).some((m) => m.id === input.model))
      throw new HTTPException(400, { message: "Unknown model" });
    const res = db.update(conversations).set({ ...input, updatedAt: now().toISOString() }).where(eq(conversations.id, id)).run();
    if (res.changes === 0) notFound("Conversation");
    return c.json(conversationDetail(db, id));
  });

  app.delete("/conversations/:id", (c) => {
    const res = db.delete(conversations).where(eq(conversations.id, idParam(c.req.param("id")))).run();
    if (res.changes === 0) notFound("Conversation");
    return c.body(null, 204);
  });

  // --------------------------------------------------------------- messages
  app.post("/conversations/:id/messages", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = await body(c.req, sendMessageSchema);
    const conv = db.select().from(conversations).where(eq(conversations.id, id)).get();
    if (!conv) notFound("Conversation");

    const resolved = await resolveModel(db, ai, conv.model);
    if (!resolved.ok) throw new HTTPException(resolved.status, { message: resolved.error });
    const { provider, model: catalog, apiModel } = resolved;

    // Images attached by the student (must be stored image files).
    const imgDocs = imageDocuments(db, input.imageDocumentIds ?? []);
    if (imgDocs.length !== (input.imageDocumentIds ?? []).length) throw new HTTPException(400, { message: "Attachment not found" });
    for (const d of imgDocs) {
      if (!VISION_MIME.has(d.mime) || !d.storedName)
        throw new HTTPException(400, { message: `“${d.title}” isn't an image the model can read` });
    }
    if (imgDocs.length && !catalog.vision) {
      throw new HTTPException(400, {
        message: `${catalog.label} can't read images. Switch model in the chat header, or transcribe the image in the Library first.`,
      });
    }

    // Local retrieval from this course's materials (nothing leaves the Mac here).
    const retrieved = conv.useMaterials ? retrieveSources(db, conv, input.content) : { sources: [], texts: [] };

    const needed: AiConsentScope[] = ["chat"];
    if (retrieved.sources.length) needed.push("materials");
    if (imgDocs.length) needed.push("images");
    const missing = missingConsent(db, provider, needed);
    if (missing.length) {
      return c.json(
        {
          error: "Consent needed before sending this to the AI provider",
          consentRequired: { provider: provider.id, label: provider.label, scopes: missing, dataFlow: provider.dataFlow },
        },
        409,
      );
    }

    const images: ImageInput[] = imgDocs.map((d) => ({
      mime: d.mime,
      data: readFileSync(storedPath(dataDir, d.storedName)).toString("base64"),
    }));
    const system = buildSystemPrompt(db, conv, conv.mode);
    const history = historyTurns(db, conv.id);

    // Spending guard: refuse before sending if the worst case could exceed a limit.
    const limits = getLimits(db);
    const chars =
      system.length +
      history.reduce((n, t) => n + t.content.length, 0) +
      input.content.length +
      retrieved.texts.reduce((n, t) => n + Math.min(t.length, 1600), 0);
    const worst = worstCaseCost(catalog, estimateInputTokens(chars, images.length), limits.maxOutputTokens);
    const over = checkBudget(db, catalog, worst, today());
    if (over) throw new HTTPException(402, { message: over });

    const stamp = now().toISOString();
    const [userRow] = db
      .insert(messages)
      .values({
        conversationId: conv.id,
        role: "user",
        content: input.content,
        mode: conv.mode,
        attachments: JSON.stringify(imgDocs.map((d) => d.id)),
        createdAt: stamp,
      })
      .returning()
      .all();
    const isFirst = history.length === 0;
    db.update(conversations)
      .set({
        updatedAt: stamp,
        ...(isFirst && conv.title === "New conversation"
          ? { title: input.content.replace(/\s+/g, " ").slice(0, 70) }
          : {}),
      })
      .where(eq(conversations.id, conv.id))
      .run();

    const sourcesBlock = formatSourcesBlock(retrieved.sources, retrieved.texts);
    // Guided Solve: record the hint level / check on the attempt and tell the tutor how much to give.
    const attempt = db
      .select()
      .from(solveAttempts)
      .where(and(eq(solveAttempts.conversationId, conv.id), eq(solveAttempts.status, "active")))
      .get();
    const level = attempt ? input.hintLevel : undefined;
    if (attempt && (level || input.check)) {
      db.update(solveAttempts)
        .set({
          highestHint: Math.max(attempt.highestHint, level ?? 0),
          hints: attempt.hints + (level ? 1 : 0),
          checks: attempt.checks + (input.check ? 1 : 0),
          updatedAt: stamp,
        })
        .where(eq(solveAttempts.id, attempt.id))
        .run();
    }
    const studentText =
      (level ? `[HINT LEVEL ${level}] ${HINT_INSTRUCTION[level]}\n\n` : "") +
      (input.revealSolution || level === 4 ? "[REVEAL_FULL_SOLUTION] " : "") +
      input.content +
      (imgDocs.length ? `\n\n(${imgDocs.length} image${imgDocs.length > 1 ? "s" : ""} attached.)` : "");
    const current = {
      role: "user" as const,
      content: sourcesBlock
        ? `${sourcesBlock}\n\n<student_message>\n${studentText}\n</student_message>`
        : conv.useMaterials
          ? `(No matching excerpts were found in the student's imported materials for this course.)\n\n${studentText}`
          : studentText,
      images,
    };
    const turns = [...history];
    const last = turns[turns.length - 1];
    if (last?.role === "user") turns.push({ role: "assistant", content: "(no reply)" });
    turns.push(current);

    const controller = new AbortController();
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => controller.abort());
      const send = (ev: TutorStreamEvent) => stream.writeSSE({ data: JSON.stringify(ev) });
      await send({
        type: "start",
        userMessage: toChatMessage(db, userRow!),
        sources: retrieved.sources,
        provider: provider.id,
        model: catalog.label,
      });
      let raw = "";
      let streamed = 0;
      let model = apiModel;
      let usage = NO_USAGE;
      let costUsd = 0;
      const record = () => {
        costUsd = costOf(catalog.price, usage);
        recordUsage(db, { provider: provider.id, model, purpose: "chat", conversationId: conv.id, usage, costUsd, now: now() });
      };
      try {
        for await (const ev of provider.stream(
          { model: apiModel, system, messages: turns, maxTokens: limits.maxOutputTokens },
          controller.signal,
        )) {
          if (ev.type === "text") {
            raw += ev.text;
            // Never stream hidden reference tags: only send text that is safely before any "<answer".
            const visible = streamSafeText(raw);
            if (visible.length > streamed) {
              await send({ type: "delta", text: visible.slice(streamed) });
              streamed = visible.length;
            }
          } else {
            usage = ev.usage;
            model = ev.model;
          }
        }
        record();
      } catch (e) {
        let msg = e instanceof ProviderError ? e.message : controller.signal.aborted ? "Stopped" : "The AI request failed";
        // Plan limit reached: pause ChatGPT requests and explain (never retry or switch billing).
        if (e instanceof ProviderError && e.code === USAGE_LIMIT_CODE) {
          msg = chatGPTLimitMessage();
          setChatGPTLimit(db, msg, now());
        }
        const [errRow] = db
          .insert(messages)
          .values({
            conversationId: conv.id,
            role: "assistant",
            content: raw,
            mode: conv.mode,
            sources: JSON.stringify(retrieved.sources),
            provider: provider.id,
            model: apiModel,
            status: "error",
            error: msg,
            createdAt: now().toISOString(),
          })
          .returning()
          .all();
        void errRow;
        await send({ type: "error", error: msg });
        return;
      }

      // Hidden reference answers (Guided Solve) are stored for checking, never shown or kept in the message.
      const hidden = extractReferenceTags(raw);
      storeReferences(db, conv.id, hidden.refs, now().toISOString());
      const p = postProcess(hidden.content, retrieved.sources, retrieved.texts);
      const [asst] = db
        .insert(messages)
        .values({
          conversationId: conv.id,
          role: "assistant",
          content: p.content,
          mode: conv.mode,
          sources: JSON.stringify(retrieved.sources),
          cited: JSON.stringify(p.cited),
          grounding: p.grounding,
          provider: provider.id,
          model,
          ...usage,
          costUsd,
          createdAt: now().toISOString(),
        })
        .returning()
        .all();

      // Mistakes detected by the tutor → notebook (merge repeats).
      const touched: number[] = [];
      for (const m of p.mistakes) {
        const key = mistakeKey(m.summary);
        const existing = db
          .select()
          .from(mistakes)
          .where(and(eq(mistakes.courseId, conv.courseId), eq(mistakes.status, "open")))
          .all()
          .find((x) => mistakeKey(x.summary) === key);
        if (existing) {
          db.update(mistakes)
            .set({ occurrences: existing.occurrences + 1, nextReviewOn: today() })
            .where(eq(mistakes.id, existing.id))
            .run();
          touched.push(existing.id);
        } else {
          const [row] = db
            .insert(mistakes)
            .values({
              courseId: conv.courseId,
              topicId: matchTopic(db, conv.courseId, m.topic, conv.topicId),
              conversationId: conv.id,
              summary: m.summary,
              detail: m.topic ? `Topic: ${m.topic}` : "",
              origin: "tutor",
              nextReviewOn: nextReviewDate(today(), 0),
              createdAt: now().toISOString(),
            })
            .returning({ id: mistakes.id })
            .all();
          touched.push(row!.id);
          logActivity(db, "mistake_logged", { courseId: conv.courseId, data: { summary: m.summary } });
        }
      }
      const found: Mistake[] = touched.length ? mistakeRows(db, today(), inArray(mistakes.id, touched)) : [];
      db.update(conversations).set({ updatedAt: now().toISOString() }).where(eq(conversations.id, conv.id)).run();
      await send({ type: "done", message: toChatMessage(db, asst!), mistakes: found });
    });
  });
}
