/** AI providers, consent, tutor conversations and streaming replies. */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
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
  nextReviewDate,
  providerSelectSchema,
  sendMessageSchema,
  type AiConsentScope,
} from "../../shared/domain";
import type { DB } from "../db/client";
import { chapters, conversations, courses, documents, messages, mistakes, settings, topics } from "../db/schema";
import { body, idParam, notFound, type RouteContext } from "../http";
import {
  getActiveProviderId,
  getConsent,
  grantConsent,
  missingConsent,
  resolveProvider,
  revokeConsent,
  setActiveProviderId,
} from "../ai/registry";
import { ProviderError, type ImageInput } from "../ai/types";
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
    })
    .from(conversations)
    .innerJoin(courses, eq(courses.id, conversations.courseId))
    .leftJoin(chapters, eq(chapters.id, conversations.chapterId))
    .leftJoin(topics, eq(topics.id, conversations.topicId))
    .where(where)
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .all();
  return rows.map(({ c, course, chapterTitle, topicTitle, n }) => ({
    id: c.id,
    course: courseRef(course),
    chapter: c.chapterId && chapterTitle ? { id: c.chapterId, title: chapterTitle } : null,
    topic: c.topicId && topicTitle ? { id: c.topicId, title: topicTitle } : null,
    mode: c.mode,
    title: c.title,
    useMaterials: c.useMaterials,
    messageCount: Number(n),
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
    .where(eq(documents.courseId, summary.course.id))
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
  app.get("/ai/status", async (c) => {
    const providers = await Promise.all(
      ai.providers.map(async (p) => {
        const s = await p.status();
        return {
          id: p.id,
          label: p.label,
          local: p.local,
          available: s.available,
          reason: s.reason,
          model: s.model,
          vision: s.vision,
          dataFlow: p.dataFlow,
          consent: getConsent(db, p.id),
        };
      }),
    );
    const active = await resolveProvider(db, ai);
    return c.json({ providers, chosen: getActiveProviderId(db), active: active?.id ?? null } satisfies AiStatus);
  });

  app.put("/ai/provider", async (c) => {
    const { provider } = await body(c.req, providerSelectSchema);
    if (provider === "auto") db.delete(settings).where(eq(settings.key, "ai.provider")).run();
    else if (!ai.get(provider)) throw new HTTPException(400, { message: "Unknown provider" });
    else setActiveProviderId(db, provider);
    return c.json({ ok: true });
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
    const res = db.update(conversations).set(input).where(eq(conversations.id, id)).run();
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

    const provider = await resolveProvider(db, ai);
    if (!provider) {
      throw new HTTPException(503, {
        message: "No AI model is ready. Open Settings → AI tutor to connect Claude or a local model.",
      });
    }
    const status = await provider.status();

    // Images attached by the student (must be stored image files).
    const imgDocs = imageDocuments(db, input.imageDocumentIds ?? []);
    if (imgDocs.length !== (input.imageDocumentIds ?? []).length) throw new HTTPException(400, { message: "Attachment not found" });
    for (const d of imgDocs) {
      if (!VISION_MIME.has(d.mime) || !d.storedName)
        throw new HTTPException(400, { message: `“${d.title}” isn't an image the model can read` });
    }
    if (imgDocs.length && !status.vision) {
      throw new HTTPException(400, {
        message: `${provider.label} (${status.model}) can't read images. Transcribe the image in the Library first, or switch to a vision-capable model in Settings.`,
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
    const studentText =
      (input.revealSolution ? "[REVEAL_FULL_SOLUTION] " : "") +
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
        model: status.model,
      });
      let raw = "";
      let model = status.model;
      let usage = { inputTokens: 0, outputTokens: 0 };
      try {
        for await (const ev of provider.stream({ system, messages: turns, maxTokens: 16000 }, controller.signal)) {
          if (ev.type === "text") {
            raw += ev.text;
            await send({ type: "delta", text: ev.text });
          } else {
            usage = ev.usage;
            model = ev.model;
          }
        }
      } catch (e) {
        const msg = e instanceof ProviderError ? e.message : controller.signal.aborted ? "Stopped" : "The AI request failed";
        const [errRow] = db
          .insert(messages)
          .values({
            conversationId: conv.id,
            role: "assistant",
            content: raw,
            mode: conv.mode,
            sources: JSON.stringify(retrieved.sources),
            provider: provider.id,
            model,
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

      const p = postProcess(raw, retrieved.sources);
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
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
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
