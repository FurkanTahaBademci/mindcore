import { useState, type FormEvent } from "react";
import { api, errorMessage, type ApiKey } from "../lib/api.tsx";
import { useAuth, useMe } from "../lib/auth.tsx";
import { formatDate, formatDateTime, formatRelative, ROLE_LABELS } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, ConfirmDialog, Field, StatusBadge, useToast } from "../components/ui.tsx";

const MIN_PASSWORD = 10;
const MAX_NAME = 120;
/** API ile aynı kural (packages/core/src/schemas.ts, UpdateMeInput). */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u2800]/u;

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
          <DisplayName current={user.displayName} />
          <dl className="facts">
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

      <LegacyKeys />
    </div>
  );
}

function DisplayName({ current }: { current: string }) {
  const { setMe } = useAuth();
  const toast = useToast();
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = value.replace(/\s+/g, " ").trim();
  const changed = name !== current;
  const invalid = !changed
    ? null
    : !name
      ? "Ad boş olamaz."
      : HIDDEN_CHARS.test(value)
        ? "Ad görünmez ya da kontrol karakteri içeremez."
        : name.length > MAX_NAME
          ? `Ad en fazla ${MAX_NAME} karakter olabilir.`
          : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !changed || invalid) return;
    setBusy(true);
    setError(null);
    try {
      const me = await api.updateMe({ displayName: name });
      setMe(me);
      setValue(me.user.displayName);
      toast("Adınız güncellendi");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card-pad form" onSubmit={submit} style={{ paddingBottom: 0 }} noValidate>
      <Field label="Görünen ad" hint="Ekip arkadaşlarınız sizi bu adla görür." error={invalid ?? error}>
        {(p) => (
          <input
            {...p}
            className="input"
            autoComplete="name"
            required
            maxLength={MAX_NAME}
            readOnly={busy}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
        )}
      </Field>
      <div className="form-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={busy || !changed || !!invalid}>
          Kaydet
        </Button>
      </div>
    </form>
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
        {done && <Alert tone="ok">Şifreniz değiştirildi. Diğer cihazlardaki panel oturumlarınız kapatıldı; bağlı uygulamalarınız çalışmaya devam eder.</Alert>}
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
          <span className="small muted">Bağlı uygulamalarınız etkilenmez (şifre sıfırlama bağlantısı ise onları da kapatır).</span>
        </div>
      </form>
    </section>
  );
}

/**
 * Eski API anahtarları: bağlantılar artık MCP (OAuth) ile kurulur. Kalan anahtarlar yalnızca listelenir ve
 * iptal edilebilir; hiç etkin anahtar yoksa bölüm gösterilmez.
 */
function LegacyKeys() {
  const toast = useToast();
  const keys = useAsync<ApiKey[]>(() => api.apiKeys(), []);
  const [revoking, setRevoking] = useState<ApiKey | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = keys.state.status === "ready" ? keys.state.data.filter((k) => !k.revokedAt) : [];
  if (active.length === 0) return null;

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setError(null);
    try {
      const ids = revoking === "all" ? active.map((k) => k.id) : [revoking.id];
      for (const id of ids) await api.revokeApiKey(id);
      const now = new Date().toISOString();
      keys.setData((xs) => xs.map((k) => (ids.includes(k.id) ? { ...k, revokedAt: now } : k)));
      toast(ids.length > 1 ? "Tüm anahtarlar iptal edildi" : "Anahtar iptal edildi");
      setRevoking(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" aria-labelledby="legacy-keys">
      <div className="section-head">
        <h2 id="legacy-keys">Eski API anahtarları</h2>
        {active.length > 1 && (
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              setError(null);
              setRevoking("all");
            }}
          >
            Tümünü iptal et
          </Button>
        )}
      </div>
      <p className="muted small" style={{ maxWidth: "64ch" }}>
        Araçlar artık MCP bağlantısıyla, onay ekranı üzerinden bağlanır. Aşağıdaki anahtarlar önceki kurulumlardan kalmıştır;
        kullanmıyorsanız iptal edin.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Ad</th>
              <th scope="col">Önek</th>
              <th scope="col">Oluşturulma</th>
              <th scope="col">Son kullanım</th>
              <th scope="col" className="actions">
                <span className="sr-only">İşlemler</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {active.map((k) => (
              <tr key={k.id}>
                <td style={{ fontWeight: 600 }}>{k.name}</td>
                <td>
                  <code>{k.keyPrefix}…</code>
                </td>
                <td className="muted" data-label="Oluşturulma">{formatDate(k.createdAt)}</td>
                <td className="muted" data-label="Son kullanım">{k.lastUsedAt ? formatRelative(k.lastUsedAt) : "Hiç kullanılmadı"}</td>
                <td className="actions">
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setError(null);
                      setRevoking(k);
                    }}
                  >
                    İptal et
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={!!revoking}
        title={
          revoking === "all" ? `${active.length} anahtarın tümü iptal edilsin mi?` : `“${revoking?.name ?? ""}” iptal edilsin mi?`
        }
        confirmLabel={revoking === "all" ? "Tümünü iptal et" : "Anahtarı iptal et"}
        busy={busy}
        error={error}
        onConfirm={revoke}
        onClose={() => {
          setRevoking(null);
          setError(null);
        }}
      >
        Bu anahtarı kullanan betik ya da araçlar hemen erişimini kaybeder. İşlem geri alınamaz.
      </ConfirmDialog>
    </section>
  );
}
