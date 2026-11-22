import { ChevronRight, MessageSquareText, Pencil, ScanText, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { ConsentRequired, DocumentPage as DocumentPageText } from "@shared/api";
import { CURRICULUM_LABEL, DOCUMENT_KINDS, DOCUMENT_KIND_LABEL, type DocumentKind } from "@shared/domain";
import { Markdown } from "../components/Markdown";
import { PdfViewer, type PdfViewerHandle } from "../components/PdfViewer";
import { ConsentDialog, TextStatusTag, formatBytes, needsClassificationReview, uncertainPages } from "../components/materials";
import { ConfirmDialog, ErrorState, Loading, Spinner, errorMessage, useToast } from "../components/ui";
import {
  ConsentRequiredError,
  transcribePage,
  useCourse,
  useCreateConversation,
  useDeleteDocument,
  useDocument,
  useDocumentPages,
  useDocumentLinks,
  useCourses,
  useOcrDocument,
  useSavePageText,
  useUpdateDocument,
} from "../lib/api";
import { relativeTime } from "../lib/format";

const ORIGIN_LABEL = {
  pdf: "Text from the PDF",
  manual: "Typed by you",
  ai: "Transcribed by AI (check it)",
  ocr: "Read on this Mac",
  ebook: "From your SABIS e-book",
} as const;

export function DocumentPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get("page")) || 1);
  const setPage = (p: number) => setParams({ page: String(p) }, { replace: true });
  const { data: doc, isLoading, error, refetch } = useDocument(id);
  const { data: pages } = useDocumentPages(id);
  const { data: course } = useCourse(doc?.course.id ?? NaN);
  const viewer = useRef<PdfViewerHandle>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const update = useUpdateDocument();
  const del = useDeleteDocument();
  const savePage = useSavePageText();
  const ocr = useOcrDocument();
  const links = useDocumentLinks();
  const { data: allCourses } = useCourses();
  const createConv = useCreateConversation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [consent, setConsent] = useState<ConsentRequired["consentRequired"] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [meta, setMeta] = useState(false);

  const current = pages?.find((p) => p.page === page);
  useEffect(() => setEditing(false), [page]);

  if (isLoading) return <Loading />;
  if (error || !doc) return <ErrorState error={error ?? new Error("Not found")} retry={refetch} />;

  const isPdf = doc.mime === "application/pdf";
  const isImage = doc.mime.startsWith("image/");
  const isEbook = doc.mime === "text/x-sabis-ebook";
  const text = current?.text ?? "";

  const transcribe = async () => {
    setTranscribing(true);
    try {
      const image = isPdf ? await viewer.current?.capturePage() : undefined;
      await transcribePage(doc.id, page, image);
      await qc.invalidateQueries();
      toast("Transcribed. Check it against the original.");
    } catch (e) {
      if (e instanceof ConsentRequiredError) setConsent(e.info.consentRequired);
      else toast(errorMessage(e), "error");
    } finally {
      setTranscribing(false);
    }
  };

  const askTutor = () =>
    createConv.mutate(
      { courseId: doc.course.id, chapterId: doc.chapter?.id ?? null, mode: "explain", title: `${doc.title}${doc.pageCount > 1 ? ` · p. ${page}` : ""}` },
      {
        onSuccess: (c) => {
          const prompt = `Explain ${doc.pageCount > 1 ? `page ${page} of ` : ""}“${doc.title}” to me at my syllabus depth.`;
          navigate(`/tutor/${c.id}?draft=${encodeURIComponent(prompt)}`);
        },
        onError: (e) => toast(errorMessage(e), "error"),
      },
    );

  return (
    <div className="page doc-page" data-color={doc.course.color}>
      <div className="crumbs">
        <Link to="/library">Library</Link>
        <ChevronRight size={13} />
        <span>{CURRICULUM_LABEL[doc.course.curriculum]}</span>
        <ChevronRight size={13} />
        <Link to={`/courses/${doc.course.id}`}>
          {doc.course.name}
          {doc.course.code && ` ${doc.course.code}`}
        </Link>
      </div>
      <header className="page-head" style={{ marginBottom: 18 }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: "clamp(24px, 3vw, 34px)" }}>{doc.title}</h1>
          <p className="lede" style={{ fontSize: 13.5 }}>
            {DOCUMENT_KIND_LABEL[doc.kind]}
            {doc.chapter && ` · ${doc.chapter.title}`}
            {doc.source && ` · ${doc.source}`}
            {doc.alsoUsedIn.length > 0 &&
              ` · also used for ${doc.alsoUsedIn.map((c) => `${CURRICULUM_LABEL[c.curriculum]} ${c.name}${c.code ? " " + c.code : ""}`).join(", ")}`}
            {doc.size > 0 && ` · ${formatBytes(doc.size)}`} · added {relativeTime(doc.createdAt)}
          </p>
        </div>
        <div className="btn-row">
          <TextStatusTag status={doc.textStatus} pages={doc.pageCount} withText={doc.pagesWithText} toCheck={uncertainPages(doc)} />
          <button className="btn" onClick={askTutor} disabled={createConv.isPending}>
            <MessageSquareText size={15} /> Ask the tutor
          </button>
          <button className="btn ghost icon" onClick={() => setMeta((v) => !v)} aria-label="Edit details">
            <Pencil size={15} />
          </button>
          <button className="btn ghost icon" onClick={() => setConfirmDelete(true)} aria-label="Delete">
            <Trash2 size={15} />
          </button>
        </div>
      </header>

      {doc.notes && (
        <p
          className={needsClassificationReview(doc) ? "tag warn" : "faint"}
          style={{ height: "auto", padding: "8px 12px", marginBottom: 14, whiteSpace: "normal", lineHeight: 1.45 }}
        >
          {doc.notes}
        </p>
      )}

      {meta && (
        <section className="panel panel-pad" style={{ marginBottom: 18 }}>
          <div className="form-grid">
            <label className="field">
              <span>Title</span>
              <input
                className="input"
                defaultValue={doc.title}
                onBlur={(e) => e.target.value.trim() && e.target.value !== doc.title && update.mutate({ id: doc.id, title: e.target.value.trim() })}
              />
            </label>
            <label className="field">
              <span>Type</span>
              <select className="select" value={doc.kind} onChange={(e) => update.mutate({ id: doc.id, kind: e.target.value as DocumentKind })}>
                {DOCUMENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {DOCUMENT_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Chapter</span>
              <select
                className="select"
                value={doc.chapter?.id ?? 0}
                onChange={(e) => update.mutate({ id: doc.id, chapterId: Number(e.target.value) || null })}
              >
                <option value={0}>Whole course</option>
                {course?.chapters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Source</span>
              <input
                className="input"
                defaultValue={doc.source}
                onBlur={(e) => e.target.value !== doc.source && update.mutate({ id: doc.id, source: e.target.value })}
              />
            </label>
          </div>
          <fieldset className="link-courses">
            <legend>Also use when tutoring</legend>
            <p className="faint">
              The tutor for these courses may cite this document too. It stays filed under {doc.course.name}, is always
              labelled with where it comes from, and never counts toward another course's progress.
            </p>
            <div className="btn-row" style={{ flexWrap: "wrap", gap: 12 }}>
              {(allCourses ?? [])
                .filter((c) => c.id !== doc.course.id)
                .map((c) => {
                  const on = doc.alsoUsedIn.some((x) => x.id === c.id);
                  return (
                    <label key={c.id} className="btn-row" style={{ gap: 6, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={links.isPending}
                        onChange={() =>
                          links.mutate(
                            {
                              id: doc.id,
                              courseIds: on
                                ? doc.alsoUsedIn.filter((x) => x.id !== c.id).map((x) => x.id)
                                : [...doc.alsoUsedIn.map((x) => x.id), c.id],
                            },
                            { onError: (e) => toast(errorMessage(e), "error") },
                          )
                        }
                      />
                      {CURRICULUM_LABEL[c.curriculum]} {c.name}
                      {c.code && ` ${c.code}`}
                    </label>
                  );
                })}
            </div>
          </fieldset>
        </section>
      )}

      <div className="doc-layout">
        <div className="doc-view">
          {isPdf && doc.fileUrl && <PdfViewer ref={viewer} url={doc.fileUrl} page={page} onPage={setPage} />}
          {isImage && doc.fileUrl && (
            <div className="image-view">
              <img src={doc.fileUrl} alt={doc.title} />
            </div>
          )}
          {isEbook && <EbookPageView documentId={doc.id} page={page} pageCount={doc.pageCount} pages={pages} onPage={setPage} />}
          {!isPdf && !isImage && !isEbook && (
            <div className="panel panel-pad">
              <Markdown source={text || "_Empty_"} />
            </div>
          )}
        </div>

        <aside className="side-card page-text">
          <h3>
            {isEbook && current?.label ? `Book p. ${current.label} · extracted text` : doc.pageCount > 1 ? `Page ${page} text` : "Text"}
            {current && current.text && (
              <span className="faint" style={{ fontWeight: 400, fontSize: 12 }}>
                {ORIGIN_LABEL[current.origin]}
                {current.origin === "ocr" && current.confidence !== null && ` · ${Math.round(current.confidence * 100)}% confidence`}
              </span>
            )}
          </h3>
          {current?.origin === "ocr" && (
            <p className={current.needsCheck ? "tag warn" : "tag"} style={{ height: "auto", padding: "6px 10px", marginBottom: 8, whiteSpace: "normal" }}>
              {current.needsCheck
                ? "Couldn't read this page reliably. Check it against the original, or type or transcribe it."
                : "Read from a scan on this Mac. It's good for search, but handwriting and maths may be wrong, so check before relying on it."}
            </p>
          )}
          {doc.pagesToCheck.length > 0 && (
            <p className="faint" style={{ fontSize: 12.5, marginBottom: 8 }}>
              Pages to check: {doc.pagesToCheck.slice(0, 30).map((n, i) => (
                <span key={n}>
                  {i > 0 && ", "}
                  <button className="link-button" onClick={() => setPage(n)}>
                    {n}
                  </button>
                </span>
              ))}
              {doc.pagesToCheck.length > 30 && ` and ${doc.pagesToCheck.length - 30} more`}
            </p>
          )}
          {doc.textStatus === "pending" ? (
            <p className="faint btn-row">
              <Spinner /> Reading text…
            </p>
          ) : editing ? (
            <>
              <textarea className="textarea mono" rows={16} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="btn-row" style={{ justifyContent: "flex-end", marginTop: 8 }}>
                <button className="btn ghost small" onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button
                  className="btn primary small"
                  disabled={savePage.isPending}
                  onClick={() =>
                    savePage.mutate(
                      { id: doc.id, page, text: draft },
                      { onSuccess: () => (setEditing(false), toast("Saved and indexed")) },
                    )
                  }
                >
                  Save text
                </button>
              </div>
            </>
          ) : text ? (
            <div className="page-text-body">
              {current?.origin === "pdf" || current?.origin === "ocr" ? <div className="plain-text">{text}</div> : <Markdown source={text} />}
            </div>
          ) : (
            <p className="faint" style={{ fontSize: 13.5 }}>
              {isImage || isPdf
                ? "No text on this page yet. Scans and photos have no text layer, so the tutor and search can't read them until they're transcribed."
                : "Empty."}
            </p>
          )}
          {!editing && doc.textStatus !== "pending" && (
            <div className="btn-row" style={{ marginTop: 12 }}>
              {(isImage || isPdf) && doc.ocrAvailable && doc.pagesWithText < doc.pageCount && (
                <button
                  className="btn small"
                  disabled={ocr.isPending}
                  onClick={() =>
                    ocr.mutate(doc.id, {
                      onSuccess: () => toast("Reading pages without text on this Mac. Nothing is uploaded."),
                      onError: (e) => toast(errorMessage(e), "error"),
                    })
                  }
                >
                  <ScanText size={14} /> Read on this Mac
                </button>
              )}
              {(isImage || isPdf) && (
                <button className="btn small" onClick={() => void transcribe()} disabled={transcribing}>
                  {transcribing ? <Spinner /> : <Sparkles size={14} />} {text ? "Re-transcribe with AI" : "Transcribe with AI"}
                </button>
              )}
              <button
                className="btn ghost small"
                onClick={() => {
                  setDraft(text);
                  setEditing(true);
                }}
              >
                <Pencil size={13} /> {text ? "Edit text" : "Type it in"}
              </button>
            </div>
          )}
          {doc.textError && <p className="error-text">{doc.textError}</p>}
        </aside>
      </div>

      <ConsentDialog
        info={consent}
        onClose={() => setConsent(null)}
        onGranted={() => {
          setConsent(null);
          void transcribe();
        }}
      />
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete “${doc.title}”?`}
        body="The file and its extracted text are removed from StudyOS. Answers that cited it keep their text but the link will stop working."
        busy={del.isPending}
        onConfirm={() =>
          del.mutate(doc.id, {
            onSuccess: () => {
              toast("Deleted");
              navigate("/library");
            },
          })
        }
      />
    </div>
  );
}

/**
 * SABIS e-book page as published (its own layout, fonts, diagrams and notation), shown next to the
 * extracted text so every symbol can be checked against the original.
 */
function EbookPageView({
  documentId,
  page,
  pageCount,
  pages,
  onPage,
}: {
  documentId: number;
  page: number;
  pageCount: number;
  pages: DocumentPageText[] | undefined;
  onPage: (p: number) => void;
}) {
  const current = pages?.find((p) => p.page === page);
  const [goto, setGoto] = useState("");
  const jump = () => {
    const hit = pages?.find((p) => p.label === goto.trim());
    if (hit) onPage(hit.page);
    setGoto("");
  };
  return (
    <div className="panel ebook-view">
      <div className="ebook-bar">
        <button className="btn ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          ‹ Prev
        </button>
        <span>
          <strong>{current?.label ? `Book p. ${current.label}` : `Page ${page}`}</strong>
          {current?.section && <span className="faint"> · {current.section}</span>}
          <span className="faint"> · {page} of {pageCount}</span>
        </span>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            jump();
          }}
        >
          <input className="input" style={{ width: 90 }} placeholder="Book p." value={goto} onChange={(e) => setGoto(e.target.value)} aria-label="Go to book page" />
        </form>
        <button className="btn ghost" disabled={page >= pageCount} onClick={() => onPage(page + 1)}>
          Next ›
        </button>
      </div>
      <iframe
        key={page}
        className="ebook-frame"
        title={`Original page ${current?.label ?? page}`}
        src={`/api/ebooks/${documentId}/pages/${page}/view`}
        sandbox="allow-same-origin"
      />
      <a className="faint" href={`/api/ebooks/${documentId}/pages/${page}/image`} target="_blank" rel="noreferrer">
        Open the page image (diagrams and graphs)
      </a>
    </div>
  );
}
