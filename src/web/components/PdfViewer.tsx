/**
 * Renders one PDF page at a time with pdf.js (in a web worker), fit to width.
 * Exposes `capturePage()` so a page can be sent for AI transcription.
 */
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Spinner } from "./ui";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfViewerHandle {
  /** PNG data URL of the current page rendered at ~1600px wide. */
  capturePage(): Promise<string>;
}

export const PdfViewer = forwardRef<
  PdfViewerHandle,
  { url: string; page: number; onPage: (p: number) => void; onCount?: (n: number) => void }
>(function PdfViewer({ url, page, onPage, onCount }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(800);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const task = pdfjs.getDocument({ url });
    task.promise.then(
      (d) => {
        if (cancelled) return;
        setDoc(d);
        onCount?.(d.numPages);
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't open this PDF"),
    );
    return () => {
      cancelled = true;
      void task.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!doc || !canvas.current) return;
    let cancelled = false;
    let renderTask: ReturnType<pdfjs.PDFPageProxy["render"]> | null = null;
    setRendering(true);
    void doc.getPage(Math.min(Math.max(1, page), doc.numPages)).then((p) => {
      if (cancelled || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      const cssScale = (width / base.width) * zoom;
      const dpr = window.devicePixelRatio || 1;
      const vp = p.getViewport({ scale: cssScale * dpr });
      const c = canvas.current;
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      c.style.width = `${Math.floor(vp.width / dpr)}px`;
      c.style.height = `${Math.floor(vp.height / dpr)}px`;
      renderTask = p.render({ canvas: c, viewport: vp });
      renderTask.promise.then(
        () => !cancelled && setRendering(false),
        () => !cancelled && setRendering(false),
      );
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, page, width, zoom]);

  useImperativeHandle(ref, () => ({
    async capturePage() {
      if (!doc) throw new Error("PDF not loaded");
      const p = await doc.getPage(page);
      const base = p.getViewport({ scale: 1 });
      const vp = p.getViewport({ scale: Math.min(3, 1600 / base.width) });
      const c = document.createElement("canvas");
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      await p.render({ canvas: c, viewport: vp }).promise;
      return c.toDataURL("image/png");
    },
  }));

  if (error) return <div className="empty">Couldn't display this PDF: {error}</div>;
  const n = doc?.numPages ?? 0;
  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <div className="btn-row">
          <button className="btn ghost icon small" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <ChevronLeft size={16} />
          </button>
          <label className="pdf-page-input">
            <input
              className="input tnum"
              type="number"
              min={1}
              max={n || undefined}
              value={page}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (v >= 1 && (!n || v <= n)) onPage(v);
              }}
              aria-label="Page number"
            />
            <span className="faint">/ {n || "…"}</span>
          </label>
          <button className="btn ghost icon small" disabled={!n || page >= n} onClick={() => onPage(page + 1)} aria-label="Next page">
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="btn-row">
          {rendering && <Spinner />}
          <button className="btn ghost icon small" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out">
            <Minus size={15} />
          </button>
          <span className="faint tnum" style={{ fontSize: 12, width: 40, textAlign: "center" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button className="btn ghost icon small" onClick={() => setZoom((z) => Math.min(3, z + 0.25))} aria-label="Zoom in">
            <Plus size={15} />
          </button>
        </div>
      </div>
      <div className="pdf-canvas-wrap" ref={wrap}>
        <canvas ref={canvas} className="pdf-canvas" />
      </div>
    </div>
  );
});
