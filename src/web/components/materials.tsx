/** Upload dialog, consent dialog and small material helpers. */
import { FileText, Image as ImageIcon, ShieldCheck, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConsentRequired, DocumentInfo } from "@shared/api";
import {
  CURRICULA,
  CURRICULUM_LABEL,
  DOCUMENT_KINDS,
  DOCUMENT_KIND_LABEL,
  type AiConsentScope,
  type DocumentKind,
  type TextStatus,
} from "@shared/domain";
import { uploadDocuments, useCourse, useCourses, useCreateTextDocument, useGrantConsent } from "../lib/api";
import { Modal, errorMessage, useToast } from "./ui";

export const SOURCE_SUGGESTIONS = ["Textbook", "My notes", "Teacher handout", "School digital platform", "Photo of my notebook"];

export function DocIcon({ doc, size = 15 }: { doc: Pick<DocumentInfo, "mime">; size?: number }) {
  return doc.mime.startsWith("image/") ? <ImageIcon size={size} /> : <FileText size={size} />;
}

/** Machine-read pages that should be checked (excludes pages with no text at all). */
export function uncertainPages(d: { pageCount: number; pagesWithText: number; pagesToCheck: number[] }) {
  return Math.max(0, d.pagesToCheck.length - (d.pageCount - d.pagesWithText));
}

/** Documents whose SABIS/Cambridge placement hasn't been confirmed by the student. */
export const needsClassificationReview = (d: { notes: string }) => d.notes.startsWith("CLASSIFICATION UNCERTAIN");

export function TextStatusTag({
  status,
  pages,
  withText,
  toCheck = 0,
}: {
  status: TextStatus;
  pages: number;
  withText: number;
  /** Pages machine-read unreliably (still need checking). */
  toCheck?: number;
}) {
  if (status === "pending") return <span className="tag">Reading text…</span>;
  if (status === "failed") return <span className="tag warn">Text extraction failed</span>;
  if (status === "needs_text")
    return (
      <span className="tag warn" title="Scans and photos have no text layer. Transcribe them so the tutor can use them.">
        {withText === 0 ? "No text yet: transcribe" : pages - withText === 1 ? "1 page needs text" : `${pages - withText} pages need text`}
      </span>
    );
  if (toCheck > 0)
    return (
      <span className="tag" title="Read from scans on this Mac. Some pages may contain recognition errors.">
        Searchable · {toCheck === 1 ? "1 page" : `${toCheck} pages`} to check
      </span>
    );
  return <span className="tag">Searchable</span>;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function UploadDialog({
  open,
  onClose,
  defaults,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  defaults?: { courseId?: number; chapterId?: number | null; topicId?: number | null; kind?: DocumentKind };
  onUploaded?: (docs: DocumentInfo[]) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: courses } = useCourses();
  const createText = useCreateTextDocument();
  const [tab, setTab] = useState<"files" | "text">("files");
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ courseId: 0, chapterId: 0, kind: "notes" as DocumentKind, source: "", title: "", text: "" });
  const input = useRef<HTMLInputElement>(null);
  const { data: course } = useCourse(f.courseId || NaN);

  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setTab(defaults?.kind === "exam_recollection" ? "text" : "files");
    setF({
      courseId: defaults?.courseId ?? courses?.[0]?.id ?? 0,
      chapterId: defaults?.chapterId ?? 0,
      kind: defaults?.kind ?? "notes",
      source: "",
      title: "",
      text: "",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && !f.courseId && courses?.[0]) setF((x) => ({ ...x, courseId: courses[0]!.id }));
  }, [open, courses, f.courseId]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const arr = [...list];
    setFiles((prev) => [...prev, ...arr]);
    if (arr.every((x) => x.type.startsWith("image/") || /\.(heic|heif)$/i.test(x.name)) && f.kind === "notes")
      setF((x) => ({ ...x, kind: "notebook_scan" }));
  };

  const submit = async () => {
    if (!f.courseId) return;
    setBusy(true);
    try {
      if (tab === "files") {
        if (!files.length) return;
        const docs = await uploadDocuments(files, {
          courseId: f.courseId,
          chapterId: f.chapterId || null,
          topicId: defaults?.topicId ?? null,
          kind: f.kind,
          source: f.source,
          title: f.title,
        });
        await qc.invalidateQueries();
        toast(`Imported ${docs.length} file${docs.length > 1 ? "s" : ""}. Reading text…`);
        onUploaded?.(docs);
      } else {
        if (!f.title.trim() || !f.text.trim()) return;
        const doc = await createText.mutateAsync({
          courseId: f.courseId,
          chapterId: f.chapterId || null,
          topicId: defaults?.topicId ?? null,
          title: f.title.trim(),
          kind: f.kind === "notes" ? "exam_recollection" : f.kind,
          source: f.source,
          text: f.text,
        });
        toast("Saved to your library");
        onUploaded?.([doc]);
      }
      onClose();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Add study material"
      description="Files are stored only on this computer, in StudyOS's data folder. Text is extracted locally."
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={busy || !f.courseId || (tab === "files" ? !files.length : !f.title.trim() || !f.text.trim())}
          >
            {busy ? "Importing…" : tab === "files" ? `Import ${files.length || ""} file${files.length === 1 ? "" : "s"}` : "Save"}
          </button>
        </>
      }
    >
      <div className="segmented" role="group" aria-label="Material type">
        <button type="button" aria-pressed={tab === "files"} onClick={() => setTab("files")}>
          Upload files
        </button>
        <button
          type="button"
          aria-pressed={tab === "text"}
          onClick={() => {
            setTab("text");
            setF((x) => ({ ...x, kind: "exam_recollection" }));
          }}
        >
          Type a question or note
        </button>
      </div>

      {tab === "files" ? (
        <div
          className={drag ? "dropzone over" : "dropzone"}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            addFiles(e.dataTransfer.files);
          }}
          onClick={() => input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        >
          <Upload size={20} />
          <div>
            <strong>Drop PDFs, photos or scans here</strong>, or click to choose
          </div>
          <small className="faint">
            PDF · JPG/PNG/WebP · iPhone HEIC (converted locally) · TXT/MD. Export slides and Word documents as PDF.
          </small>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.heic,.heif,.txt,.md,application/pdf,image/*,text/plain,text/markdown"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {files.length > 0 && (
            <ul className="file-list" onClick={(e) => e.stopPropagation()}>
              {files.map((file, i) => (
                <li key={i}>
                  <span>{file.name}</span>
                  <span className="faint">{formatBytes(file.size)}</span>
                  <button type="button" className="btn ghost small" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <label className="field">
            <span>Title</span>
            <input
              className="input"
              value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              placeholder="e.g. P3 June mock, question about vectors"
            />
          </label>
          <label className="field">
            <span>Text (Markdown and LaTeX welcome)</span>
            <textarea
              className="textarea mono"
              rows={7}
              value={f.text}
              onChange={(e) => setF({ ...f, text: e.target.value })}
              placeholder={"What you remember of the question, e.g.\nThe line l has equation r = (1,2,0) + λ(2,-1,3)…"}
            />
          </label>
        </>
      )}

      <div className="form-grid">
        <label className="field">
          <span>Course</span>
          <select
            className="select"
            value={f.courseId}
            onChange={(e) => setF({ ...f, courseId: Number(e.target.value), chapterId: 0 })}
          >
            {CURRICULA.map((cur) => (
              <optgroup key={cur} label={CURRICULUM_LABEL[cur]}>
                {courses
                  ?.filter((c) => c.curriculum === cur)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.code ? ` ${c.code}` : ""}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Chapter (optional)</span>
          <select className="select" value={f.chapterId} onChange={(e) => setF({ ...f, chapterId: Number(e.target.value) })}>
            <option value={0}>Whole course</option>
            {course?.chapters.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Type</span>
          <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as DocumentKind })}>
            {DOCUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {DOCUMENT_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Source</span>
          <input
            className="input"
            list="source-suggestions"
            value={f.source}
            onChange={(e) => setF({ ...f, source: e.target.value })}
            placeholder="e.g. Textbook, School digital platform"
          />
          <datalist id="source-suggestions">
            {SOURCE_SUGGESTIONS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        {tab === "files" && files.length === 1 && (
          <label className="field span-2">
            <span>Title (optional)</span>
            <input
              className="input"
              value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              placeholder={files[0]!.name.replace(/\.[^.]+$/, "")}
            />
          </label>
        )}
      </div>
    </Modal>
  );
}

const SCOPE_TEXT: Record<AiConsentScope, string> = {
  chat: "Your messages, the conversation so far, and course context (course, papers, topic)",
  materials: "Short excerpts from your imported materials that match your question (shown under each answer)",
  images: "Images you attach or ask to transcribe (photos, scans, rendered PDF pages)",
};

/** Asks before anything is sent to a non-local AI provider. */
export function ConsentDialog({
  info,
  onClose,
  onGranted,
}: {
  info: ConsentRequired["consentRequired"] | null;
  onClose: () => void;
  onGranted: () => void;
}) {
  const grant = useGrantConsent();
  const toast = useToast();
  return (
    <Modal
      open={!!info}
      onClose={onClose}
      title={`Allow sending to ${info?.label ?? ""}?`}
      description="StudyOS asks once per kind of data. You can withdraw this any time in Settings → AI tutor."
      onSubmit={() =>
        info &&
        grant.mutate(
          { provider: info.provider, scopes: info.scopes },
          { onSuccess: onGranted, onError: (e) => toast(errorMessage(e), "error") },
        )
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Not now
          </button>
          <button type="submit" className="btn primary" disabled={grant.isPending}>
            <ShieldCheck size={15} /> Allow and continue
          </button>
        </>
      }
    >
      {info && (
        <>
          <p className="muted" style={{ fontSize: 14 }}>
            To answer, this will be sent to <b>{info.label}</b>:
          </p>
          <ul className="consent-list">
            {info.scopes.map((s) => (
              <li key={s}>{SCOPE_TEXT[s]}</li>
            ))}
          </ul>
          <p className="faint" style={{ fontSize: 13 }}>
            {info.dataFlow}
          </p>
        </>
      )}
    </Modal>
  );
}

export function SectionNote({ children }: { children: ReactNode }) {
  return (
    <p className="faint" style={{ fontSize: 13 }}>
      {children}
    </p>
  );
}
