/** Small shared UI primitives. */
import clsx from "clsx";
import { X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CURRICULUM_LABEL,
  TOPIC_STATUSES,
  TOPIC_STATUS_LABEL,
  type Curriculum,
  type StatusCounts,
  type TopicStatus,
} from "@shared/domain";

// ------------------------------------------------------------ status glyph

/**
 * Moon-phase glyph for mastery: ○ not started, ◔ learning, ◑ reviewing, ● confident.
 */
export function StatusGlyph({ status, size = 16 }: { status: TopicStatus; size?: number }) {
  const r = 6.25;
  const c = 8;
  const fraction = { not_started: 0, learning: 0.25, reviewing: 0.5, confident: 1 }[status];
  let fill: ReactNode = null;
  if (fraction >= 1) {
    fill = <circle cx={c} cy={c} r={r - 1.6} fill="var(--st)" />;
  } else if (fraction > 0) {
    const rr = r - 1.6;
    const angle = fraction * 2 * Math.PI;
    const x = c + rr * Math.sin(angle);
    const y = c - rr * Math.cos(angle);
    const large = fraction > 0.5 ? 1 : 0;
    fill = <path d={`M${c} ${c} L${c} ${c - rr} A${rr} ${rr} 0 ${large} 1 ${x} ${y} Z`} fill="var(--st)" />;
  }
  return (
    <svg
      className="status-glyph"
      data-status={status}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--st)" strokeWidth="1.5" />
      {fill}
    </svg>
  );
}

export function MasteryStrip({ counts, thin }: { counts: StatusCounts; thin?: boolean }) {
  const order: TopicStatus[] = ["confident", "reviewing", "learning", "not_started"];
  const total = order.reduce((s, k) => s + counts[k], 0);
  return (
    <div
      className={clsx("strip", thin && "thin")}
      role="img"
      aria-label={
        total
          ? order.map((k) => `${counts[k]} ${TOPIC_STATUS_LABEL[k].toLowerCase()}`).join(", ")
          : "No topics yet"
      }
    >
      {total > 0 &&
        order.map((k) =>
          counts[k] > 0 ? <span key={k} className={`s-${k}`} style={{ flexGrow: counts[k] }} /> : null,
        )}
    </div>
  );
}

export function StatusLegend({ counts }: { counts?: StatusCounts }) {
  return (
    <div className="legend">
      {[...TOPIC_STATUSES].reverse().map((s) => (
        <span key={s}>
          <StatusGlyph status={s} size={13} />
          {TOPIC_STATUS_LABEL[s]}
          {counts && <b className="tnum" style={{ fontWeight: 500 }}>{counts[s]}</b>}
        </span>
      ))}
    </div>
  );
}

export function CurriculumBadge({ curriculum }: { curriculum: Curriculum }) {
  return (
    <span className="cur-badge" data-curriculum={curriculum}>
      {CURRICULUM_LABEL[curriculum]}
    </span>
  );
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Loading" />;
}

export function Loading() {
  return (
    <div className="loading">
      <Spinner />
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <strong>Something didn't load.</strong>
      <span>{error instanceof Error ? error.message : String(error)}</span>
      {retry && (
        <button className="btn small" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- modal

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  wide,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean;
  onSubmit?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Without an explicit autoFocus the browser focuses the close button;
      // prefer the first form field instead.
      requestAnimationFrame(() => {
        if (document.activeElement?.closest(".modal-head")) {
          d.querySelector<HTMLElement>(".modal-body :is(input, select, textarea, button)")?.focus();
        }
      });
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={clsx("modal", wide && "wide")}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose(); // click on backdrop
      }}
    >
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          <div className="modal-head">
            <div>
              <h2>{title}</h2>
              {description && <p>{description}</p>}
            </div>
            <button type="button" className="btn ghost icon small" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
          <div className="modal-body">{children}</div>
          <div className="modal-foot">{footer}</div>
        </form>
      )}
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel = "Delete",
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  busy?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      onSubmit={onConfirm}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn danger" disabled={busy} autoFocus>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="muted">{body}</p>
    </Modal>
  );
}

// -------------------------------------------------------------------- menu

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
}

export function Menu({ trigger, items, label }: { trigger: ReactNode; items: MenuItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        type="button"
        className="btn ghost icon small"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger}
      </button>
      {open && (
        <div className="menu" role="menu">
          {items.map((it, i) => (
            <div key={i}>
              {it.divider && <hr />}
              <button
                type="button"
                role="menuitem"
                className={clsx(it.danger && "danger")}
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.onSelect();
                }}
              >
                {it.icon}
                {it.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ toasts

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
}
const ToastCtx = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={clsx("toast", t.kind === "error" && "error")}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong";
}
