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
import type {
  ApiError,
  ChapterWithTopics,
  CourseDetail,
  CourseSummary,
  ExamWithCourse,
  Overview,
  Resource,
  SessionWithRefs,
  StudySession,
  TopicDetail,
} from "@shared/api";
import type { z } from "zod";
import type {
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
