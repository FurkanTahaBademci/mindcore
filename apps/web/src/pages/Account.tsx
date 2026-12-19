import { useState, type FormEvent } from "react";
import { api, errorMessage } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, ROLE_LABELS } from "../lib/format.tsx";
import { useTitle } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, Field, StatusBadge } from "../components/ui.tsx";

const MIN_PASSWORD = 10;

export function Account() {
  useTitle("Hesap");
  const { user, orgs } = useMe();

  return (
    <div className="page">
      <PageHead title="Hesap" lede="Hesap bilgileriniz ve güvenlik ayarlarınız." />

      <div className="split">
        <section className="card" aria-labelledby="profile">
          <div className="card-pad" style={{ paddingBottom: 0 }}>
            <h2 id="profile" style={{ fontSize: "var(--step-1)" }}>
              Profil
            </h2>
          </div>
          <dl className="facts">
            <div>
              <dt>Ad</dt>
              <dd>{user.displayName}</dd>
            </div>
            <div>
              <dt>E-posta</dt>
              <dd>{user.email}</dd>
            </div>
            <div>
              <dt>Durum</dt>
              <dd className="row" style={{ gap: 6 }}>
                <StatusBadge status={user.status} />
                {user.isAdmin && <span className="badge badge-admin">Platform yöneticisi</span>}
              </dd>
            </div>
            <div>
              <dt>Üyelik başlangıcı</dt>
              <dd>{formatDateTime(user.createdAt)}</dd>
            </div>
            <div>
              <dt>Son giriş</dt>
              <dd>{user.lastLoginAt ? formatDateTime(user.lastLoginAt) : "—"}</dd>
            </div>
          </dl>
        </section>

        <section className="card" aria-labelledby="orgs">
          <div className="card-pad" style={{ paddingBottom: 0 }}>
            <h2 id="orgs" style={{ fontSize: "var(--step-1)" }}>
              Organizasyonlar
            </h2>
          </div>
          {orgs.length === 0 ? (
            <p className="card-pad muted">Henüz bir organizasyona üye değilsiniz.</p>
          ) : (
            <dl className="facts">
              {orgs.map((o) => (
                <div key={o.id}>
                  <dt>{o.role ? (ROLE_LABELS[o.role] ?? o.role) : "Üye"}</dt>
                  <dd>
                    {o.name} <code className="muted">{o.slug}</code>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </div>

      <ChangePassword email={user.email} />
    </div>
  );
}

function ChangePassword({ email }: { email: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const nextError = next && next.length < MIN_PASSWORD ? `Şifre en az ${MIN_PASSWORD} karakter olmalı.` : null;
  const confirmError = confirm && confirm !== next ? "Şifreler eşleşmiyor." : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    setError(null);
    if (next.length < MIN_PASSWORD) return setError(`Yeni şifre en az ${MIN_PASSWORD} karakter olmalı.`);
    if (next !== confirm) return setError("Yeni şifreler eşleşmiyor.");
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(true);
    } catch (err) {
      // Yanlış mevcut şifre 400 döner: oturum kapanmaz, form hatası olarak gösterilir.
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" aria-labelledby="pw">
      <div className="section-head">
        <h2 id="pw">Şifreyi değiştir</h2>
      </div>
      <form className="card card-pad form" onSubmit={submit} style={{ maxWidth: 560 }}>
        {done && <Alert tone="ok">Şifreniz değiştirildi. Diğer cihazlardaki oturumlarınız kapatıldı.</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <Field label="Mevcut şifre">
          {(p) => (
            <input
              {...p}
              className="input"
              type="password"
              autoComplete="current-password"
              required
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          )}
        </Field>
        <Field label="Yeni şifre" hint={`En az ${MIN_PASSWORD} karakter.`} error={nextError}>
          {(p) => (
            <input
              {...p}
              className="input"
              type="password"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD}
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          )}
        </Field>
        <Field label="Yeni şifre (tekrar)" error={confirmError}>
          {(p) => (
            <input
              {...p}
              className="input"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          )}
        </Field>
        <div className="form-actions">
          <Button type="submit" variant="primary" loading={busy}>
            Şifreyi değiştir
          </Button>
          <span className="small muted">API anahtarlarınız etkilenmez.</span>
        </div>
      </form>
    </section>
  );
}
