import { useEffect, useState, useSyncExternalStore } from "react";
import { api, type RegistrationMode } from "./api.tsx";

/**
 * Sunucunun kayıt modu (GET /v1/auth/config). Sayfa ömrü boyunca bir kez sorulur.
 * Bilinene kadar `null` döner; okunamazsa "invite" sayılır (kayıt arayüzü gizli kalır).
 */
let cached: RegistrationMode | null = null;
let inflight: Promise<RegistrationMode> | null = null;

function load(): Promise<RegistrationMode> {
  inflight ??= api
    .authConfig()
    .then((c) => (c.registrationMode === "approval" ? "approval" : "invite"))
    .catch(() => "invite" as const)
    .then((m) => (cached = m));
  return inflight;
}

export function useRegistrationMode(): RegistrationMode | null {
  const [mode, setMode] = useState<RegistrationMode | null>(cached);
  useEffect(() => {
    if (cached) return;
    let alive = true;
    void load().then((m) => alive && setMode(m));
    return () => {
      alive = false;
    };
  }, []);
  return mode;
}

/** Sunucunun şifre kuralı: en az 10 karakter (packages/core Password). */
export const MIN_PASSWORD = 10;

/**
 * Şifre gücü ipucu. Sunucu yalnızca uzunluğu şart koşar; bu ölçek kullanıcıyı daha uzun ve
 * çeşitli bir şifreye yönlendirmek içindir, kural değildir.
 */
export function passwordStrength(pw: string): { level: 0 | 1 | 2 | 3; label: string } {
  if (pw.length === 0) return { level: 0, label: "" };
  if (pw.length < MIN_PASSWORD) return { level: 0, label: `Çok kısa: en az ${MIN_PASSWORD} karakter gerekli` };
  const classes = [/[a-zçğıöşü]/, /[A-ZÇĞİÖŞÜ]/, /\d/, /[^\p{L}\d]/u].filter((r) => r.test(pw)).length;
  if (pw.length >= 16 && classes >= 2) return { level: 3, label: "Güçlü" };
  if (pw.length >= 12 || classes >= 3) return { level: 2, label: "İyi" };
  return { level: 1, label: "Kabul edilir; daha uzun bir şifre daha güvenli olur" };
}

/* ---------- Onay bekleyen başvuru sayısı (yönetici menüsündeki rozet) ---------- */

let pendingCount: number | null = null;
let pendingFetchedAt = 0;
const listeners = new Set<() => void>();

/** Yönetim sayfası listeyi yeniledikçe rozeti günceller. */
export function setPendingCount(n: number) {
  pendingCount = n;
  pendingFetchedAt = Date.now();
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/**
 * Yöneticiler için onay bekleyen başvuru sayısı. `refreshKey` değiştikçe (ör. sayfa geçişi)
 * en fazla 30 saniyede bir sunucudan yeniden okunur. Yönetici değilse ya da okunamazsa null.
 */
export function usePendingCount(enabled: boolean, refreshKey?: string): number | null {
  const count = useSyncExternalStore(subscribe, () => pendingCount);
  useEffect(() => {
    if (!enabled || Date.now() - pendingFetchedAt < 30_000) return;
    pendingFetchedAt = Date.now();
    api
      .adminRegistrations()
      .then((r) => setPendingCount(r.registrations.length))
      .catch(() => {});
  }, [enabled, refreshKey]);
  return enabled ? count : null;
}
