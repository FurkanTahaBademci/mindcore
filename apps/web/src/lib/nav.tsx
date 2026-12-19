/**
 * Giriş sonrası dönülecek yol. Yalnızca aynı kökenli göreli yollara izin verilir
 * (açık yönlendirme olmasın): "/" ile başlamalı, "//" ya da "/\" ile başlamamalı.
 */
export function safeNext(path: string | null | undefined): string | null {
  if (!path || typeof path !== "string") return null;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return null;
  if (/[\u0000-\u001f]/.test(path)) return null;
  try {
    const u = new URL(path, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}
