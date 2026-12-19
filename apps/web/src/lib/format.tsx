import type { MemoryKind, Scope, UserStatus } from "./api.tsx";

const dateFmt = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const numFmt = new Intl.NumberFormat("tr-TR");
const relFmt = new Intl.RelativeTimeFormat("tr-TR", { numeric: "auto" });

export const formatNumber = (n: number) => numFmt.format(n);
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return "az önce";
  if (abs < 3600) return relFmt.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return relFmt.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return relFmt.format(Math.round(diff / 86400), "day");
  return formatDate(iso);
}

export const KIND_LABELS: Record<MemoryKind, string> = {
  message: "Mesaj",
  conversation: "Konuşma",
  code: "Kod",
  file: "Dosya",
  decision: "Karar",
  note: "Not",
  summary: "Özet",
};

export const SCOPE_LABELS: Record<Scope, string> = {
  personal: "Kişisel",
  team: "Ekip",
  org: "Organizasyon",
};

export const STATUS_LABELS: Record<UserStatus, string> = {
  invited: "Davet edildi",
  active: "Etkin",
  suspended: "Askıda",
  pending: "Onay bekliyor",
  rejected: "Reddedildi",
};

export const PLATFORM_LABELS: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
  mcp: "MCP",
  api: "API",
};

export const ROLE_LABELS: Record<string, string> = {
  owner: "Sahip",
  admin: "Organizasyon yöneticisi",
  member: "Üye",
};

export const platformLabel = (p: string) => PLATFORM_LABELS[p] ?? p;

/** Türkçe karakterleri sadeleştirip proje kısa adı üretir (API: küçük harf, rakam, '-'). */
export function slugify(input: string): string {
  const map: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
  return input
    .toLocaleLowerCase("tr-TR")
    .replace(/[çğıöşüâîû]/g, (c) => map[c] ?? c)
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
