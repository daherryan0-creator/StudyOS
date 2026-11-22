import { ConnectedNotebooks } from "../components/ConnectedNotebooks";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { CURRICULA, CURRICULUM_LABEL, DOCUMENT_KINDS, DOCUMENT_KIND_LABEL, type Curriculum } from "@shared/domain";
import { DocIcon, TextStatusTag, uncertainPages, needsClassificationReview, UploadDialog, formatBytes } from "../components/materials";
import { CurriculumBadge, ErrorState, Loading } from "../components/ui";
import { useCourses, useDocuments, useSearch } from "../lib/api";
import { relativeTime } from "../lib/format";

/** Turn «highlighted» snippet markers into <mark>. */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(/(«[^»]*»)/g);
  return (
    <span>
      {parts.map((p, i) => (p.startsWith("«") ? <mark key={i}>{p.slice(1, -1)}</mark> : <span key={i}>{p}</span>))}
    </span>
  );
}

export function LibraryPage() {
  const [scope, setScope] = useState<"all" | Curriculum>("all");
  const [courseId, setCourseId] = useState(0);
  const [kind, setKind] = useState("all");
  const [q, setQ] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const { data: courses } = useCourses();
  const { data: docs, isLoading, error, refetch } = useDocuments({
    curriculum: scope,
    courseId: courseId || undefined,
    kind,
  });
  const search = useSearch(q, { curriculum: scope, courseId: courseId || undefined });

  const grouped = useMemo(() => {
    const m = new Map<number, NonNullable<typeof docs>>();
    for (const d of docs ?? []) m.set(d.course.id, [...(m.get(d.course.id) ?? []), d]);
    return [...m.values()];
  }, [docs]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Library</span>
          <h1>Your study material</h1>
          <p className="lede">
            Textbooks, notes, notebook photos, worksheets and questions you remember. Stored on this Mac, searchable,
            and available to the tutor with page references.
          </p>
        </div>
        <button className="btn primary" onClick={() => setUploadOpen(true)}>
          <Plus size={15} /> Add material
        </button>
      </header>

      <ConnectedNotebooks />

      <div className="toolbar" style={{ marginTop: 0 }}>
        <div className="btn-row" style={{ flex: 1 }}>
          <label className="search" style={{ maxWidth: 360 }}>
            <Search size={15} />
            <input
              className="input"
              placeholder="Search inside your materials…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search inside materials"
            />
          </label>
          <div className="segmented" role="group" aria-label="Curriculum">
            <button aria-pressed={scope === "all"} onClick={() => (setScope("all"), setCourseId(0))}>
              All
            </button>
            {CURRICULA.map((c) => (
              <button key={c} aria-pressed={scope === c} onClick={() => (setScope(c), setCourseId(0))}>
                {CURRICULUM_LABEL[c]}
              </button>
            ))}
          </div>
        </div>
        <div className="btn-row">
          <select
            className="select"
            style={{ width: "auto" }}
            value={courseId}
            onChange={(e) => setCourseId(Number(e.target.value))}
            aria-label="Course"
          >
            <option value={0}>All courses</option>
            {courses
              ?.filter((c) => scope === "all" || c.curriculum === scope)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {CURRICULUM_LABEL[c.curriculum]} · {c.name}
                  {c.code ? ` ${c.code}` : ""}
                </option>
              ))}
          </select>
          <select className="select" style={{ width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type">
            <option value="all">All types</option>
            {DOCUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {DOCUMENT_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {q.trim().length > 1 && (
        <section className="panel panel-pad" style={{ marginBottom: 26 }}>
          <div className="eyebrow" style={{ marginBottom: 8 }}>
            Matches inside documents
          </div>
          {search.isLoading ? (
            <p className="faint">Searching…</p>
          ) : !search.data?.length ? (
            <p className="faint" style={{ fontSize: 14 }}>
              No matches. Scanned pages and photos only become searchable after they are transcribed.
            </p>
          ) : (
            <div className="list">
              {search.data.map((r, i) => (
                <Link
                  key={i}
                  to={`/library/${r.document.id}?page=${r.page}`}
                  className="list-item"
                  data-color={r.document.course.color}
                >
                  <span className="course-dot" />
                  <div className="grow">
                    <div className="title">
                      {r.document.title} <span className="faint">· page {r.page}</span>
                    </div>
                    <div className="sub search-snippet">
                      <Snippet text={r.snippet} />
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} retry={refetch} />
      ) : !docs?.length ? (
        <div className="empty">
          <strong>No material here yet.</strong>
          <span>
            Start with one PDF of notes or a textbook chapter. StudyOS extracts the text locally so you (and the tutor)
            can search it by page.
          </span>
          <button className="btn small" onClick={() => setUploadOpen(true)}>
            <Plus size={14} /> Add material
          </button>
        </div>
      ) : (
        grouped.map((list) => (
          <section key={list[0]!.course.id} className="section" style={{ marginTop: 22 }} data-color={list[0]!.course.color}>
            <div className="ledger-head" style={{ marginBottom: 4 }}>
              <CurriculumBadge curriculum={list[0]!.course.curriculum} />
              <h2 style={{ fontSize: 20 }}>
                {list[0]!.course.name}
                {list[0]!.course.code && <span className="faint mono" style={{ fontSize: 12 }}> {list[0]!.course.code}</span>}
              </h2>
              <span className="faint" style={{ marginLeft: "auto", fontSize: 13 }}>
                {list.length} item{list.length > 1 ? "s" : ""}
              </span>
            </div>
            <div className="list">
              {list.map((d) => (
                <Link key={d.id} to={`/library/${d.id}`} className="list-item doc-row">
                  <span className="doc-icon">
                    <DocIcon doc={d} />
                  </span>
                  <div className="grow">
                    <div className="title">{d.title}</div>
                    <div className="sub">
                      {DOCUMENT_KIND_LABEL[d.kind]}
                      {d.chapter && ` · ${d.chapter.title}`}
                      {d.source && ` · ${d.source}`}
                      {d.mime === "application/pdf" && ` · ${d.pageCount} pages`}
                      {d.size > 0 && ` · ${formatBytes(d.size)}`} · {relativeTime(d.createdAt)}
                    </div>
                  </div>
                  {needsClassificationReview(d) && <span className="tag warn" title={d.notes}>Check classification</span>}
                  <TextStatusTag status={d.textStatus} pages={d.pageCount} withText={d.pagesWithText} toCheck={uncertainPages(d)} />
                </Link>
              ))}
            </div>
          </section>
        ))
      )}

      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} defaults={{ courseId: courseId || undefined }} />
    </div>
  );
}
