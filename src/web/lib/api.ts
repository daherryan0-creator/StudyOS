/**
 * Typed client for the local StudyOS API plus TanStack Query hooks.
 * Every mutation invalidates all queries: data is tiny and local, so this is
 * fast and keeps every view consistent without hand-tuned cache keys.
 */
import {
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import type { NotePreview, TopicHit,
  AiStatus,
  ApiError,
  ChapterWithTopics,
  ConsentRequired,
  Conversation,
  ConversationSummary,
  DocumentInfo,
  DocumentPage,
  Mistake,
  SearchResult,
  TutorStreamEvent,
  UsageLimits,
  CourseDetail,
  CourseSummary,
  ExamWithCourse,
  Overview,
  Resource,
  SessionWithRefs,
  StudySession,
  TopicDetail,
  RevisionPlan,
  RevisionPlanSummary,
  RevisionStart,
  CardSuggestion,
  Flashcard,
  FlashcardDeck,
  RevisionNote,
  RevisionNoteSummary,
  SolveAttempt,
  SolveFinish,
  SolveStart,
  RetestStart,
} from "@shared/api";
import type { z } from "zod";
import type {
  solveStartSchema,
  cardCreateSchema,
  noteCreateSchema,
  noteDraftSchema,
  revisionPlanCreateSchema,
  AiConsentScope,
  conversationCreateSchema,
  conversationUpdateSchema,
  documentUpdateSchema,
  mistakeCreateSchema,
  mistakeUpdateSchema,
  textDocumentSchema,
  courseCreateSchema,
  courseUpdateSchema,
  examCreateSchema,
  examUpdateSchema,
  resourceCreateSchema,
  sessionCreateSchema,
  PaperStatus,
  TopicStatus,
} from "@shared/domain";

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues?: ApiError["issues"],
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiRequestError("Can't reach the StudyOS server. Is `npm run dev` running?", 0);
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.status === 409 && data && typeof data === "object" && "consentRequired" in data)
    throw new ConsentRequiredError(data as ConsentRequired);
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiError>;
    throw new ApiRequestError(err.error ?? `Request failed (${res.status})`, res.status, err.issues);
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>("GET", p),
  post: <T>(p: string, b?: unknown) => request<T>("POST", p, b ?? {}),
  patch: <T>(p: string, b: unknown) => request<T>("PATCH", p, b),
  put: <T>(p: string, b: unknown) => request<T>("PUT", p, b),
  del: (p: string) => request<void>("DELETE", p),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: true },
  },
});

// ------------------------------------------------------------------ queries

export const useOverview = () =>
  useQuery({ queryKey: ["overview"], queryFn: () => api.get<Overview>("/overview") });
export const useCourses = (archived = false) =>
  useQuery({
    queryKey: ["courses", archived],
    queryFn: () => api.get<CourseSummary[]>(`/courses${archived ? "?archived=1" : ""}`),
  });
export const useCourse = (id: number) =>
  useQuery({
    queryKey: ["course", id],
    queryFn: () => api.get<CourseDetail>(`/courses/${id}`),
    enabled: Number.isFinite(id),
  });
export const useTopic = (id: number) =>
  useQuery({
    queryKey: ["topic", id],
    queryFn: () => api.get<TopicDetail>(`/topics/${id}`),
    enabled: Number.isFinite(id),
  });
export const useExams = () =>
  useQuery({ queryKey: ["exams"], queryFn: () => api.get<ExamWithCourse[]>("/exams") });
export const useSessions = (limit = 200) =>
  useQuery({
    queryKey: ["sessions", limit],
    queryFn: () => api.get<SessionWithRefs[]>(`/sessions?limit=${limit}`),
  });

// ---------------------------------------------------------------- mutations

function useApiMutation<TVars, TData = unknown>(
  fn: (v: TVars) => Promise<TData>,
  opts: Omit<UseMutationOptions<TData, ApiRequestError, TVars>, "mutationFn"> = {},
) {
  const qc = useQueryClient();
  return useMutation<TData, ApiRequestError, TVars>({
    mutationFn: fn,
    ...opts,
    onSettled: async (...args) => {
      await qc.invalidateQueries();
      await opts.onSettled?.(...args);
    },
  });
}

type In<S extends z.ZodType> = z.input<S>;

export const useCreateCourse = () =>
  useApiMutation((v: In<typeof courseCreateSchema>) => api.post<CourseDetail>("/courses", v));
export const useUpdateCourse = () =>
  useApiMutation(({ id, ...v }: { id: number } & In<typeof courseUpdateSchema>) =>
    api.patch<CourseDetail>(`/courses/${id}`, v),
  );
export const useDeleteCourse = () => useApiMutation((id: number) => api.del(`/courses/${id}`));
export const useImportOutline = () =>
  useApiMutation(({ courseId, text }: { courseId: number; text: string }) =>
    api.post<{ chapters: number; topics: number }>(`/courses/${courseId}/outline`, { text }),
  );

export const useUpdatePaper = () =>
  useApiMutation(({ id, ...v }: { id: number; status?: PaperStatus; notes?: string }) =>
    api.patch<CourseDetail>(`/papers/${id}`, v),
  );

export const useCreateChapter = () =>
  useApiMutation(({ courseId, title }: { courseId: number; title: string }) =>
    api.post<ChapterWithTopics>(`/courses/${courseId}/chapters`, { title }),
  );
export const useUpdateChapter = () =>
  useApiMutation(({ id, title }: { id: number; title: string }) => api.patch(`/chapters/${id}`, { title }));
export const useDeleteChapter = () => useApiMutation((id: number) => api.del(`/chapters/${id}`));
export const useReorderChapters = () =>
  useApiMutation(({ courseId, ids }: { courseId: number; ids: number[] }) =>
    api.put(`/courses/${courseId}/chapters/order`, { ids }),
  );

export const useCreateTopic = () =>
  useApiMutation(({ chapterId, title }: { chapterId: number; title: string }) =>
    api.post(`/chapters/${chapterId}/topics`, { title }),
  );
export const useReorderTopics = () =>
  useApiMutation(({ chapterId, ids }: { chapterId: number; ids: number[] }) =>
    api.put(`/chapters/${chapterId}/topics/order`, { ids }),
  );
export const useDeleteTopic = () => useApiMutation((id: number) => api.del(`/topics/${id}`));

type TopicPatch = { id: number; title?: string; status?: TopicStatus; notes?: string; silent?: boolean };

/** Topic updates are optimistic for status/title so cycling feels instant. */
export function useUpdateTopic() {
  const qc = useQueryClient();
  return useMutation<TopicDetail, ApiRequestError, TopicPatch>({
    mutationKey: ["topic-update"],
    // Run topic updates one at a time so the server applies them in click order.
    scope: { id: "topic-update" },
    mutationFn: ({ id, silent: _silent, ...v }) => api.patch<TopicDetail>(`/topics/${id}`, v),
    onMutate: async ({ id, status, title }) => {
      if (!status && !title) return;
      // Stop in-flight refetches from overwriting the optimistic value.
      await qc.cancelQueries({ queryKey: ["course"] });
      await qc.cancelQueries({ queryKey: ["topic", id] });
      const patch = { ...(status ? { status } : {}), ...(title ? { title } : {}) };
      for (const [key, data] of qc.getQueriesData<CourseDetail>({ queryKey: ["course"] })) {
        if (!data?.chapters) continue;
        qc.setQueryData<CourseDetail>(key, {
          ...data,
          chapters: data.chapters.map((ch) => ({
            ...ch,
            topics: ch.topics.map((t) => (t.id === id ? { ...t, ...patch } : t)),
          })),
        });
      }
      qc.setQueryData<TopicDetail>(["topic", id], (old) => (old ? { ...old, ...patch } : old));
    },
    onSuccess: (data, vars) => {
      // Notes autosave must not overwrite what is currently in the editor.
      qc.setQueryData<TopicDetail>(["topic", vars.id], (old) => {
        if (!old) return data;
        const merged = vars.silent ? { ...data, notes: old.notes } : data;
        // A newer optimistic status may already be showing; keep it.
        return qc.isMutating({ mutationKey: ["topic-update"] }) > 1 ? { ...merged, status: old.status } : merged;
      });
    },
    onSettled: (_d, _e, vars) => {
      // Only resync once the last queued topic change has finished, so rapid
      // clicks never flicker back to an older server state.
      if (qc.isMutating({ mutationKey: ["topic-update"] }) > 1) return;
      return vars.silent ? qc.invalidateQueries({ queryKey: ["course"] }) : qc.invalidateQueries();
    },
  });
}

export const useCreateResource = () =>
  useApiMutation(({ topicId, ...v }: { topicId: number } & In<typeof resourceCreateSchema>) =>
    api.post<Resource>(`/topics/${topicId}/resources`, v),
  );
export const useDeleteResource = () => useApiMutation((id: number) => api.del(`/resources/${id}`));

export const useCreateExam = () =>
  useApiMutation((v: In<typeof examCreateSchema>) => api.post<ExamWithCourse>("/exams", v));
export const useUpdateExam = () =>
  useApiMutation(({ id, ...v }: { id: number } & In<typeof examUpdateSchema>) =>
    api.patch<ExamWithCourse>(`/exams/${id}`, v),
  );
export const useDeleteExam = () => useApiMutation((id: number) => api.del(`/exams/${id}`));

export const useLogSession = () =>
  useApiMutation((v: In<typeof sessionCreateSchema>) => api.post<StudySession>("/sessions", v));
export const useDeleteSession = () => useApiMutation((id: number) => api.del(`/sessions/${id}`));

// ---------------------------------------------------------------------------
// Phase 2: materials
// ---------------------------------------------------------------------------

export const useDocuments = (filter: { courseId?: number; curriculum?: string; kind?: string; topicId?: number } = {}) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== "" && v !== "all") qs.set(k, String(v));
  return useQuery({
    queryKey: ["documents", filter],
    queryFn: () => api.get<DocumentInfo[]>(`/documents?${qs}`),
    // Keep polling while any document is still being processed.
    refetchInterval: (q) => (q.state.data?.some((d) => d.textStatus === "pending") ? 1500 : false),
  });
};
export const useDocument = (id: number) =>
  useQuery({
    queryKey: ["document", id],
    queryFn: () => api.get<DocumentInfo>(`/documents/${id}`),
    enabled: Number.isFinite(id),
    refetchInterval: (q) => (q.state.data?.textStatus === "pending" ? 1500 : false),
  });
export const useDocumentPages = (id: number) =>
  useQuery({
    queryKey: ["document-pages", id],
    queryFn: () => api.get<DocumentPage[]>(`/documents/${id}/pages`),
    enabled: Number.isFinite(id),
  });
export const useSearch = (q: string, filter: { courseId?: number; curriculum?: string } = {}) => {
  const qs = new URLSearchParams({ q });
  if (filter.courseId) qs.set("courseId", String(filter.courseId));
  if (filter.curriculum && filter.curriculum !== "all") qs.set("curriculum", filter.curriculum);
  return useQuery({
    queryKey: ["search", q, filter],
    queryFn: () => api.get<SearchResult[]>(`/search?${qs}`),
    enabled: q.trim().length > 1,
  });
};

export async function uploadDocuments(
  files: File[],
  meta: { courseId: number; chapterId?: number | null; topicId?: number | null; kind: string; source: string; title?: string },
): Promise<DocumentInfo[]> {
  const fd = new FormData();
  fd.set("courseId", String(meta.courseId));
  if (meta.chapterId) fd.set("chapterId", String(meta.chapterId));
  if (meta.topicId) fd.set("topicId", String(meta.topicId));
  fd.set("kind", meta.kind);
  fd.set("source", meta.source);
  if (meta.title && files.length === 1) fd.set("title", meta.title);
  for (const f of files) fd.append("file", f);
  const res = await fetch("/api/documents", { method: "POST", body: fd });
  const data = (await res.json().catch(() => null)) as DocumentInfo[] | ApiError | null;
  if (!res.ok) throw new ApiRequestError((data as ApiError | null)?.error ?? `Upload failed (${res.status})`, res.status);
  return data as DocumentInfo[];
}

export const useUpdateDocument = () =>
  useApiMutation(({ id, ...v }: { id: number } & In<typeof documentUpdateSchema>) =>
    api.patch<DocumentInfo>(`/documents/${id}`, v),
  );
export const useDeleteDocument = () => useApiMutation((id: number) => api.del(`/documents/${id}`));
export const useCreateTextDocument = () =>
  useApiMutation((v: In<typeof textDocumentSchema>) => api.post<DocumentInfo>("/documents/text", v));
export const useSavePageText = () =>
  useApiMutation(({ id, page, text }: { id: number; page: number; text: string }) =>
    api.put<DocumentPage>(`/documents/${id}/pages/${page}`, { text }),
  );

/** Transcribe a page/image with the AI. May throw a ConsentRequiredError. */
export async function transcribePage(id: number, page: number, image?: string): Promise<DocumentPage> {
  const res = await fetch(`/api/documents/${id}/pages/${page}/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(image ? { image } : {}),
  });
  const data = (await res.json().catch(() => null)) as DocumentPage | ConsentRequired | ApiError | null;
  if (res.status === 409 && data && "consentRequired" in data) throw new ConsentRequiredError(data);
  if (!res.ok) throw new ApiRequestError((data as ApiError | null)?.error ?? `Failed (${res.status})`, res.status);
  return data as DocumentPage;
}

// ---------------------------------------------------------------------------
// Phase 2: AI tutor
// ---------------------------------------------------------------------------

export class ConsentRequiredError extends Error {
  constructor(readonly info: ConsentRequired) {
    super(info.error);
  }
}

export const useAiStatus = () =>
  useQuery({
    queryKey: ["ai-status"],
    queryFn: () => api.get<AiStatus>("/ai/status"),
    // Poll quickly while the student finishes ChatGPT sign-in in the browser.
    refetchInterval: (q) => (q.state.data?.chatgpt?.status === "connecting" ? 1500 : 20_000),
  });
export const useDocumentLinks = () =>
  useApiMutation((v: { id: number; courseIds: number[] }) => api.put(`/documents/${v.id}/links`, { courseIds: v.courseIds }));
export const useOcrDocument = () => useApiMutation((id: number) => api.post(`/documents/${id}/ocr`));
export const useSetPaidApi = () => useApiMutation((enabled: boolean) => api.put("/ai/paid-api", { enabled }));
export const useChatGPTSignIn = () => useApiMutation(() => api.post("/chatgpt/sign-in"));
export const useChatGPTCancel = () => useApiMutation(() => api.post("/chatgpt/cancel"));
export const useChatGPTDisconnect = () => useApiMutation(() => api.post<{ revoked: boolean }>("/chatgpt/disconnect"));
export const useChatGPTRefreshModels = () => useApiMutation(() => api.post("/chatgpt/models/refresh"));
export const useChatGPTResume = () => useApiMutation(() => api.del("/chatgpt/limit"));
export const useSetDefaultModel = () => useApiMutation((model: string) => api.put("/ai/default-model", { model }));
export const useSetLimits = () => useApiMutation((limits: UsageLimits) => api.put<UsageLimits>("/ai/limits", limits));
export const useBackupNow = () =>
  useApiMutation(() => api.post<{ file: string; size: number; integrity: string; courseCount: number }>("/backup"));
export const useGrantConsent = () =>
  useApiMutation((v: { provider: string; scopes: AiConsentScope[] }) => api.post("/ai/consent", v));
export const useRevokeConsent = () => useApiMutation((provider: string) => api.del(`/ai/consent/${provider}`));

export const useConversations = (courseId?: number) =>
  useQuery({
    queryKey: ["conversations", courseId ?? "all"],
    queryFn: () => api.get<ConversationSummary[]>(`/conversations${courseId ? `?courseId=${courseId}` : ""}`),
  });
export const useConversation = (id: number) =>
  useQuery({
    queryKey: ["conversation", id],
    queryFn: () => api.get<Conversation>(`/conversations/${id}`),
    enabled: Number.isFinite(id),
  });
export const useCreateConversation = () =>
  useApiMutation((v: In<typeof conversationCreateSchema>) => api.post<Conversation>("/conversations", v));
export const useUpdateConversation = () =>
  useApiMutation(({ id, ...v }: { id: number } & In<typeof conversationUpdateSchema>) =>
    api.patch<Conversation>(`/conversations/${id}`, v),
  );
export const useDeleteConversation = () => useApiMutation((id: number) => api.del(`/conversations/${id}`));

/**
 * Send a message and stream the reply (server-sent events over fetch).
 * Throws ConsentRequiredError (409) or ApiRequestError before streaming starts.
 */
export async function streamTutorReply(
  conversationId: number,
  input: { content: string; imageDocumentIds?: number[]; revealSolution?: boolean; hintLevel?: 1 | 2 | 3 | 4; check?: boolean },
  onEvent: (e: TutorStreamEvent) => void,
  signal?: AbortSignal,
) {
  let res: Response;
  try {
    res = await fetch(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) return;
    throw new ApiRequestError("Can't reach the StudyOS server. Is `npm run dev` running?", 0);
  }
  if (!res.headers.get("content-type")?.includes("text/event-stream")) {
    const data = (await res.json().catch(() => null)) as ConsentRequired | ApiError | null;
    if (res.status === 409 && data && "consentRequired" in data) throw new ConsentRequiredError(data);
    throw new ApiRequestError((data as ApiError | null)?.error ?? `Request failed (${res.status})`, res.status);
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) onEvent(JSON.parse(data) as TutorStreamEvent);
      }
    }
  } catch (e) {
    if (!signal?.aborted) throw e;
  }
}

// ---------------------------------------------------------------------------
// Phase 2: mistakes
// ---------------------------------------------------------------------------

export const useMistakes = (filter: { courseId?: number; status?: string; due?: boolean } = {}) => {
  const qs = new URLSearchParams();
  if (filter.courseId) qs.set("courseId", String(filter.courseId));
  if (filter.status && filter.status !== "all") qs.set("status", filter.status);
  if (filter.due) qs.set("due", "1");
  return useQuery({ queryKey: ["mistakes", filter], queryFn: () => api.get<Mistake[]>(`/mistakes?${qs}`) });
};
export const useCreateMistake = () =>
  useApiMutation((v: In<typeof mistakeCreateSchema>) => api.post<Mistake>("/mistakes", v));
export const useUpdateMistake = () =>
  useApiMutation(({ id, ...v }: { id: number } & In<typeof mistakeUpdateSchema>) =>
    api.patch<Mistake>(`/mistakes/${id}`, v),
  );
export const useDeleteMistake = () => useApiMutation((id: number) => api.del(`/mistakes/${id}`));

// ------------------------------------------------------------ Exam Tomorrow
export const useRevisionPlans = () =>
  useQuery({ queryKey: ["revision-plans"], queryFn: () => api.get<RevisionPlanSummary[]>("/revision/plans") });
export const useRevisionPlan = (id: number) =>
  useQuery({
    queryKey: ["revision-plan", id],
    queryFn: () => api.get<RevisionPlan>(`/revision/plans/${id}`),
    enabled: Number.isFinite(id),
  });
export const useCreateRevisionPlan = () =>
  useApiMutation((v: In<typeof revisionPlanCreateSchema>) => api.post<RevisionPlan>("/revision/plans", v));
export const useStartBlock = () => useApiMutation((id: number) => api.post<RevisionStart>(`/revision/blocks/${id}/start`));
export const useCompleteBlock = () =>
  useApiMutation(({ id, ...v }: { id: number; confidence: number; minutesSpent?: number; note?: string }) =>
    api.post<RevisionPlan>(`/revision/blocks/${id}/complete`, v),
  );
export const useSkipBlock = () => useApiMutation((id: number) => api.post<RevisionPlan>(`/revision/blocks/${id}/skip`));
export const useSetTimeLeft = () =>
  useApiMutation(({ id, hoursLeft }: { id: number; hoursLeft: number }) =>
    api.put<RevisionPlan>(`/revision/plans/${id}/time`, { hoursLeft }),
  );
export const useDeleteRevisionPlan = () => useApiMutation((id: number) => api.del(`/revision/plans/${id}`));


// Individually approved local notebook backups; never calls an AI provider.
import type { ConnectedNotebook } from '@shared/notebooks';
import { notebookConnectSchema, notebookUpdateSchema } from '@shared/notebooks';
export const useNotebooks = () => useQuery({ queryKey: ['notebooks'], queryFn: () => api.get<ConnectedNotebook[]>('/notebooks'), refetchInterval: 30_000 });
export const useConnectNotebook = () => useApiMutation((v: In<typeof notebookConnectSchema>) => api.post<ConnectedNotebook>('/notebooks', v));
export const useSyncNotebook = () => useApiMutation((id: string) => api.post<ConnectedNotebook>(`/notebooks/${id}/sync`));
export const useUpdateNotebook = () => useApiMutation(({ id, ...v }: { id: string } & In<typeof notebookUpdateSchema>) => api.patch<ConnectedNotebook>(`/notebooks/${id}`, v));
export const useDisconnectNotebook = () => useApiMutation((id: string) => api.del(`/notebooks/${id}`));

// ------------------------------------------------------- notes & flashcards
export const useNotes = (filter: { courseId?: number; topicId?: number } = {}) => {
  const qs = new URLSearchParams();
  if (filter.courseId) qs.set("courseId", String(filter.courseId));
  if (filter.topicId) qs.set("topicId", String(filter.topicId));
  return useQuery({ queryKey: ["notes", filter], queryFn: () => api.get<RevisionNoteSummary[]>(`/notes?${qs}`) });
};
export const useNote = (id: number) =>
  useQuery({ queryKey: ["note", id], queryFn: () => api.get<RevisionNote>(`/notes/${id}`), enabled: Number.isFinite(id) });
export const useCreateNote = () => useApiMutation((v: In<typeof noteCreateSchema>) => api.post<RevisionNote>("/notes", v));
/** May throw ConsentRequiredError (409) before anything is sent. */
export const useDraftNote = () => useApiMutation((v: In<typeof noteDraftSchema>) => api.post<RevisionNote>("/notes/draft", v));
export const useUpdateNote = () =>
  useApiMutation(({ id, ...v }: { id: number; title?: string; content?: string }) => api.patch<RevisionNote>(`/notes/${id}`, v));
export const useDeleteNote = () => useApiMutation((id: number) => api.del(`/notes/${id}`));
/** What a note would be built from (no AI call). */
export const useNotePreview = (v: In<typeof noteDraftSchema> | null) =>
  useQuery({
    queryKey: ["note-preview", v],
    queryFn: () => api.post<NotePreview>("/notes/preview", v),
    enabled: !!v && !!(v.chapterId || v.topicId),
    staleTime: 60_000,
  });
/** Regenerate one section, or rewrite it with more detail (AI). */
export const useNoteSection = () =>
  useApiMutation(({ id, index, action }: { id: number; index: number; action: "regenerate" | "more_detail" }) =>
    api.post<RevisionNote>(`/notes/${id}/sections/${index}`, { action }),
  );
/** Re-run the local quality checks. */
export const useCheckNote = () => useApiMutation((id: number) => api.post<RevisionNote>(`/notes/${id}/check`));

export const useFlashcardDecks = () =>
  useQuery({ queryKey: ["flashcard-decks"], queryFn: () => api.get<FlashcardDeck[]>("/flashcards/decks") });
export const useFlashcards = (filter: { courseId?: number; noteId?: number; due?: boolean } = {}, enabled = true) => {
  const qs = new URLSearchParams();
  if (filter.courseId) qs.set("courseId", String(filter.courseId));
  if (filter.noteId) qs.set("noteId", String(filter.noteId));
  if (filter.due) qs.set("due", "1");
  return useQuery({ queryKey: ["flashcards", filter], queryFn: () => api.get<Flashcard[]>(`/flashcards?${qs}`), enabled });
};
export const useCreateCards = () => useApiMutation((v: In<typeof cardCreateSchema>) => api.post<Flashcard[]>("/flashcards", v));
/** Nothing is saved. With ai: true it may throw ConsentRequiredError. */
export const useSuggestCards = () =>
  useApiMutation((v: { noteId: number; ai: boolean; section?: number }) =>
    api.post<{ cards: CardSuggestion[]; via: "local" | "ai"; model?: string }>("/flashcards/suggest", v),
  );
export const useUpdateCard = () =>
  useApiMutation(({ id, ...v }: { id: number; front?: string; back?: string; suspended?: boolean }) =>
    api.patch<Flashcard>(`/flashcards/${id}`, v),
  );
export const useDeleteCard = () => useApiMutation((id: number) => api.del(`/flashcards/${id}`));
export const useReviewCard = () =>
  useApiMutation(({ id, rating }: { id: number; rating: 1 | 2 | 3 | 4 }) => api.post<Flashcard>(`/flashcards/${id}/review`, { rating }));

// ------------------------------------------------------------ guided solving
export const useSolveAttempts = (filter: { courseId?: number } = {}) =>
  useQuery({
    queryKey: ["solve", filter],
    queryFn: () => api.get<SolveAttempt[]>(`/solve${filter.courseId ? `?courseId=${filter.courseId}` : ""}`),
  });
export const useSolveForConversation = (conversationId: number) =>
  useQuery({
    queryKey: ["solve-conv", conversationId],
    queryFn: () => api.get<SolveAttempt | null>(`/solve/by-conversation/${conversationId}`),
    enabled: Number.isFinite(conversationId),
  });
/** Opens a Guided Solve conversation; sends nothing to the AI. */
export const useStartSolve = () => useApiMutation((v: In<typeof solveStartSchema>) => api.post<SolveStart>("/solve", v));
/** Checks the final answer by calculation; the result may be correct, incorrect or "review". */
export const useSubmitSolve = () =>
  useApiMutation(({ id, ...v }: { id: number; answers: Record<string, string>; answerKey?: Record<string, string>; note?: string }) =>
    api.post<SolveFinish>(`/solve/${id}/submit`, v),
  );
/** The student's decision on an answer flagged for review. */
export const useReviewSolve = () =>
  useApiMutation(({ id, ...v }: { id: number; correct: boolean; note?: string }) => api.post<SolveFinish>(`/solve/${id}/review`, v));
/** Discard: no effect on mistakes or mastery. */
export const useAbandonSolve = () => useApiMutation((id: number) => api.post<SolveAttempt>(`/solve/${id}/abandon`));
/** Opens (or reuses) a targeted retest conversation for a mistake; sends nothing. */
export const useStartRetest = () => useApiMutation((mistakeId: number) => api.post<RetestStart>(`/mistakes/${mistakeId}/retest`));
export const useDeleteSolve = () => useApiMutation((id: number) => api.del(`/solve/${id}`));

export const useFindTopics = (q: string) =>
  useQuery({
    queryKey: ["topic-find", q.trim().toLowerCase()],
    queryFn: () => api.get<TopicHit[]>(`/topics/find?${new URLSearchParams({ q: q.trim() })}`),
    enabled: q.trim().length > 1,
    placeholderData: (prev) => prev,
  });
