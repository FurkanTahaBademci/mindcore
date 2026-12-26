import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import type { MemoryKind, UserStatus } from "../lib/api.tsx";
import { KIND_LABELS, STATUS_LABELS } from "../lib/format.tsx";

/* ---------- Simgeler (çizgi, 18px) ---------- */

const paths = {
  home: "M3 10.5 10 4l7 6.5M5 9v8h4v-5h2v5h4V9",
  memory: "M4 5h12M4 10h12M4 15h7",
  folder: "M3 6a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  key: "M12.5 3.5a4 4 0 1 1-3.3 6.3L3.5 15.5V17H6v-1.5h1.5V14H9l1.2-1.2",
  user: "M10 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6.5 7a6.5 6.5 0 0 1 13 0",
  users: "M7.5 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2 16.5a5.5 5.5 0 0 1 11 0M13 3.8a3 3 0 0 1 0 5.4M15 11.6a5.5 5.5 0 0 1 3 4.9",
  graph: "M5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM15 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 5.4l6 1.2M5.6 7l1.8 6M13.7 8.5l-4.4 5",
  tasks: "m3 5 1.5 1.5L7 4M3 12l1.5 1.5L7 11M10 5.5h7M10 12.5h7",
  comment: "M4 4h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z",
  shield: "M10 2.5 4 5v4.5c0 3.8 2.5 6.6 6 8 3.5-1.4 6-4.2 6-8V5z",
  rocket: "M10 13l-3-3c1-4 4-7 9-7 0 5-3 8-7 9zM7 10l-3 .5L3 13l3 .5M10 13l-.5 3L7 17l-.5-3",
  sun: "M10 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM10 1.5v2M10 16.5v2M1.5 10h2M16.5 10h2M4 4l1.4 1.4M14.6 14.6 16 16M4 16l1.4-1.4M14.6 5.4 16 4",
  moon: "M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7Z",
  logout: "M8 4H4v12h4M13 6l4 4-4 4M17 10H8",
  menu: "M3 5h14M3 10h14M3 15h14",
  close: "M5 5l10 10M15 5 5 15",
  copy: "M7 7V4h9v9h-3M4 7h9v9H4z",
  check: "m4 10.5 4 4 8-9",
  alert: "M10 3 2 17h16zM10 8v4M10 14.5v.5",
  info: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM10 9v5M10 6v.5",
  search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12Zm4.5-1.5L17 17",
  trash: "M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11",
  plus: "M10 4v12M4 10h12",
  back: "M12 4 6 10l6 6",
  chevron: "m8 5 5 5-5 5",
  link: "M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-3 3a3 3 0 0 0 4.2 4.2l1-1",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={paths[name]} />
    </svg>
  );
}

/** İşaret: üst üste binmiş üç katman, ortadaki seçili (bağlamın süzülmesi). */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="3.2" rx="1.6" fill="currentColor" opacity="0.35" />
      <rect x="3" y="10.4" width="18" height="3.2" rx="1.6" fill="currentColor" />
      <rect x="3" y="16.8" width="18" height="3.2" rx="1.6" fill="currentColor" opacity="0.35" />
    </svg>
  );
}

/* ---------- Düğmeler ---------- */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "danger" | "ghost" | "default";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: IconName;
};

export function Button({ variant = "default", size = "md", loading, icon, children, className, ...rest }: ButtonProps) {
  const cls = [
    "btn",
    variant !== "default" && `btn-${variant}`,
    size !== "md" && `btn-${size}`,
    !children && icon && "btn-icon",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type="button" className={cls} disabled={loading || rest.disabled} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={16} /> : null}
      {children}
    </button>
  );
}

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // http üzerinde (güvenli olmayan bağlam) yedek yol
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, label = "Kopyala", size = "sm" }: { text: string; label?: string; size?: "sm" | "md" }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Button
      size={size}
      variant="ghost"
      icon={copied ? "check" : "copy"}
      onClick={async () => {
        const ok = await writeClipboard(text);
        if (ok) setCopied(true);
        else toast("Kopyalanamadı; metni elle seçin.");
      }}
    >
      {copied ? "Kopyalandı" : label}
    </Button>
  );
}

export function CodeBlock({ title, code }: { title: string; code: string }) {
  return (
    <div className="code">
      <div className="code-head">
        <span>{title}</span>
        <CopyButton text={code} />
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Yalnızca bir kez gösterilen gizli değer (API anahtarı, davet bağlantısı). */
export function SecretValue({ value, label }: { value: string; label: string }) {
  return (
    <div className="secret">
      <code aria-label={label}>{value}</code>
      <CopyButton text={value} />
    </div>
  );
}

/* ---------- Bildirimler ---------- */

export function Alert({
  tone = "info",
  children,
}: {
  tone?: "info" | "error" | "warn" | "ok";
  children: ReactNode;
}) {
  const icon: IconName = tone === "error" || tone === "warn" ? "alert" : tone === "ok" ? "check" : "info";
  return (
    <div className={`alert alert-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={icon} className="alert-icon" />
      <div>{children}</div>
    </div>
  );
}

const ToastContext = createContext<(msg: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string }[]>([]);
  const next = useRef(0);
  const push = useCallback((msg: string) => {
    const id = ++next.current;
    setItems((xs) => [...xs, { id, msg }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 3200);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="toast">
            {t.msg}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/* ---------- Durum görünümleri ---------- */

export function Loading({ label = "Yükleniyor…", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="state" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div style={{ display: "grid", gap: 12, width: "100%" }} aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className="skeleton" style={{ width: `${88 - i * 17}%` }} />
        ))}
      </div>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state">
      <Alert tone="error">{message}</Alert>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Tekrar dene
        </Button>
      )}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="state">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/* ---------- Rozetler ---------- */

export function StatusBadge({ status }: { status: UserStatus }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABELS[status]}</span>;
}

export function KindTag({ kind }: { kind: MemoryKind }) {
  return <span className={`kind kind-${kind}`}>{KIND_LABELS[kind] ?? kind}</span>;
}

/* ---------- Form alanı ---------- */

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

/* ---------- Onay penceresi ---------- */

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = "danger",
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="dialog-body">
        <h2 id={titleId} style={{ fontSize: "var(--step-1)" }}>
          {title}
        </h2>
        {children && <div className="muted">{children}</div>}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
      <div className="dialog-actions">
        <Button onClick={onClose} disabled={busy}>
          Vazgeç
        </Button>
        <Button variant={tone} loading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
