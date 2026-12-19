import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { safeNext } from "../lib/nav.tsx";
import { api, ApiError, errorMessage, type InvitationInfo } from "../lib/api.tsx";
import { useAuth } from "../lib/auth.tsx";
import { formatDateTime } from "../lib/format.tsx";
import { useTitle } from "../lib/hooks.tsx";
import { Brand, FullscreenLoader, ThemeToggle } from "../components/Layout.tsx";
import { Alert, Button, Field, KindTag } from "../components/ui.tsx";
import { useRegistrationMode } from "../lib/registration.tsx";
import type { MemoryKind } from "../lib/api.tsx";

export function PublicLayout({ children, head }: { children: ReactNode; head?: ReactNode }) {
  const mode = useRegistrationMode();
  return (
    <div className="public">
      <header className="public-head">
        <Brand />
        <div className="row">
          {head}
          <ThemeToggle />
        </div>
      </header>
      <main id="main" style={{ display: "contents" }}>
        {children}
      </main>
      <footer className="public-foot">
        <div>
          <span>MINDCORE: yapay zekâ araçları için ortak, kullanıcı denetimli hafıza</span>
          <span>{mode === "approval" ? "Kayıt yönetici onayıyla" : "Erişim yalnızca davetle"}</span>
        </div>
      </footer>
    </div>
  );
}

/* ---------- Karşılama ---------- */

const DEMO: { kind: MemoryKind; title: string; src: string; picked?: boolean; masked?: boolean }[] = [
  { kind: "decision", title: "Oturum çerezi SameSite=Strict olacak", src: "Claude Code", picked: true },
  { kind: "message", title: "Login formunda hata mesajları Türkçe", src: "Cursor" },
  { kind: "code", title: "auth/session.ts — kayan 30 günlük ömür", src: "Codex", picked: true },
  { kind: "conversation", title: "Caddy yapılandırması üzerine tartışma", src: "Claude Code" },
  { kind: "note", title: ".env içindeki anahtar", src: "Antigravity", masked: true },
  { kind: "summary", title: "Hız sınırı: 15 dakikada 10 deneme", src: "Claude Code", picked: true },
  { kind: "file", title: "docker-compose.yml", src: "Cursor" },
];

function Assembly() {
  const [phase, setPhase] = useState<"all" | "picked">("all");
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = setTimeout(() => setPhase("picked"), reduce ? 0 : 1100);
    return () => clearTimeout(t);
  }, []);
  const picked = DEMO.filter((d) => d.picked).length;
  return (
    <figure className="assembly" data-phase={phase} style={{ margin: 0 }} aria-label="Örnek: bir soru için hafızadan bağlam seçilmesi">
      <div className="assembly-head">
        <span className="assembly-query">get_context("oturum güvenliği")</span>
        <span>{phase === "picked" ? `${picked} / ${DEMO.length} kayıt` : `${DEMO.length} aday`}</span>
      </div>
      <ul className="assembly-rows">
        {DEMO.map((d) => (
          <li key={d.title} className={d.picked ? "picked" : undefined}>
            <KindTag kind={d.kind} />
            <span className="a-title">
              {d.masked ? (
                <>
                  STRIPE_KEY=<span className="masked">[gizli]</span>
                </>
              ) : (
                d.title
              )}
            </span>
            <span className="a-src">{d.src}</span>
          </li>
        ))}
      </ul>
      <figcaption className="assembly-foot">
        <span>Token bütçesi</span>
        <span className="budget" aria-hidden="true">
          <span />
        </span>
        <span className="mono">{phase === "picked" ? "1.840 / 13.200" : "13.200"}</span>
      </figcaption>
    </figure>
  );
}

export function Landing() {
  useTitle("");
  const { state } = useAuth();
  const signedIn = state.status === "authenticated";
  const signup = useRegistrationMode() === "approval";
  const cta = signedIn ? (
    <Link className="btn btn-primary btn-lg" to="/dashboard">
      Panele git
    </Link>
  ) : signup ? (
    <>
      <Link className="btn btn-primary btn-lg" to="/register">
        Kayıt ol
      </Link>
      <Link className="btn btn-lg" to="/login">
        Giriş yap
      </Link>
    </>
  ) : (
    <Link className="btn btn-primary btn-lg" to="/login">
      Giriş yap
    </Link>
  );
  return (
    <PublicLayout
      head={
        signedIn ? (
          <Link className="btn btn-sm" to="/dashboard">
            Panel
          </Link>
        ) : (
          <>
            {signup && (
              <Link className="btn btn-sm btn-ghost" to="/register">
                Kayıt ol
              </Link>
            )}
            <Link className="btn btn-sm" to="/login">
              Giriş yap
            </Link>
          </>
        )
      }
    >
      <div className="landing">
        <section className="hero">
          <div>
            <h1>Yapay zekâ araçlarınız aynı şeyi hatırlasın.</h1>
            <p className="hero-lede">
              MINDCORE; Claude Code, Codex, Cursor ve Antigravity'de geçen konuşmaları, kodu ve kararları tek bir hafızada
              toplar. Bir araç soru sorduğunda tüm geçmişi değil, yalnızca o soruya yarayan parçaları MCP üzerinden geri
              verir.
            </p>
            <div className="hero-cta">
              {cta}
              {!signedIn &&
                (signup ? (
                  <span className="muted">Kayıt olun; yönetici başvurunuzu onayladığında giriş yapabilirsiniz.</span>
                ) : (
                  <span className="muted">Hesaplar yöneticinin davetiyle açılır. Davet bağlantınız varsa ondan devam edin.</span>
                ))}
            </div>
          </div>
          <Assembly />
        </section>

        <section className="band" aria-labelledby="how">
          <h2 id="how">Nasıl çalışır</h2>
          <ol className="steps">
            <li>
              <h3>Bağlayın</h3>
              <p>Aracınıza MINDCORE adresini MCP sunucusu olarak ekleyin ve açılan ekranda bağlantıyı onaylayın. Anahtar kopyalamak gerekmez.</p>
            </li>
            <li>
              <h3>Biriksin</h3>
              <p>
                Claude Code ve Codex'te, izin verdiğiniz projelerde oturumlar otomatik kaydedilir. Diğer araçlar gerekeni
                save_memory ile kaydeder. Otomatik kaydetme varsayılan olarak kapalıdır.
              </p>
            </li>
            <li>
              <h3>Geri çağırın</h3>
              <p>
                Araç bağlam istediğinde kelime ve anlam araması birlikte çalışır; sonuç token bütçesine sığacak kadar seçilir.
              </p>
            </li>
          </ol>
        </section>

        <section className="band" aria-labelledby="tools">
          <h2 id="tools">Desteklenen araçlar</h2>
          <div className="tools">
            <div>
              <strong>Claude Code</strong>
              <span>Okuma: MCP</span>
              <span>Kayıt: otomatik (kancalarla)</span>
            </div>
            <div>
              <strong>Codex</strong>
              <span>Okuma: MCP</span>
              <span>Kayıt: otomatik (kancalarla)</span>
            </div>
            <div>
              <strong>Cursor</strong>
              <span>Okuma: MCP</span>
              <span>Kayıt: açık (save_memory)</span>
            </div>
            <div>
              <strong>Antigravity</strong>
              <span>Okuma: MCP</span>
              <span>Kayıt: açık (save_memory)</span>
            </div>
          </div>
        </section>

        <section className="band" aria-labelledby="privacy">
          <h2 id="privacy">Gizlilik</h2>
          <div className="scopes">
            <dl>
              <dt>Kişisel</dt>
              <dd>Kaydı yalnızca siz görürsünüz. Varsayılan kapsam budur.</dd>
              <dt>Ekip</dt>
              <dd>Aynı ekipteki kişiler görür; proje bir ekibe bağlıysa o ekip kullanılır. (Ekiplerin panelden yönetimi yakında.)</dd>
              <dt>Organizasyon</dt>
              <dd>Organizasyonun tüm üyeleri görür.</dd>
            </dl>
            <p className="muted">
              Kayıtlar sunucuya yazılmadan önce bilinen gizli anahtar biçimleri (API anahtarları, belirteçler, şifreler)
              maskelenir. Kendi kaydınızı istediğiniz an silebilirsiniz.
            </p>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}

/* ---------- Giriş ---------- */

export function Login() {
  useTitle("Giriş");
  const { state, refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [search] = useSearchParams();
  const from =
    safeNext(search.get("next")) ?? safeNext((location.state as { from?: string; reason?: string } | null)?.from);
  const reason =
    (location.state as { reason?: string } | null)?.reason ?? (state.status === "anonymous" ? state.reason : undefined);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const signup = useRegistrationMode() === "approval";

  if (state.status === "loading") return <FullscreenLoader />;
  if (state.status === "authenticated") return <Navigate to={from ?? "/dashboard"} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.login(email.trim(), password);
      await refresh();
      navigate(from ?? "/dashboard", { replace: true });
    } catch (err) {
      setError({ code: err instanceof ApiError ? err.code : "unknown", message: errorMessage(err) });
      setBusy(false);
    }
  }

  const suspended = error?.code === "account_suspended" || (!error && reason === "suspended");

  return (
    <PublicLayout>
      <div className="auth-wrap">
        <div className="auth-card">
          <div>
            <h1>Giriş yap</h1>
            <p className="lede">
              {signup
                ? "Hesabınızın e-posta adresi ve şifresiyle girin."
                : "Davetle oluşturulan hesabınızın e-posta adresi ve şifresiyle girin."}
            </p>
          </div>
          {suspended ? (
            <Alert tone="warn">
              <strong>Hesabınız askıya alınmış.</strong> Panel ve MCP bağlantıları bu süre boyunca
              kullanılamaz; kayıtlarınız silinmez. Yeniden açılması için yöneticinizle görüşün.
            </Alert>
          ) : error?.code === "pending_approval" ? (
            <Alert tone="info">
              <strong>Hesabınız yönetici onayı bekliyor.</strong> Başvurunuz alındı; yönetici onayladığında aynı e-posta ve
              şifreyle giriş yapabilirsiniz. E-posta gönderilmez, onay durumunu yöneticinize sorabilirsiniz.
            </Alert>
          ) : error?.code === "registration_rejected" ? (
            <Alert tone="warn">
              <strong>Kayıt başvurunuz onaylanmadı.</strong> Bir yanlışlık olduğunu düşünüyorsanız yöneticinizle görüşün
              {signup ? (
                <>
                  {" "}
                  ya da <Link to="/register">yeniden başvurun</Link>
                </>
              ) : null}
              .
            </Alert>
          ) : error ? (
            <Alert tone="error">{error.message}</Alert>
          ) : reason === "expired" ? (
            <Alert tone="info">Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın.</Alert>
          ) : null}
          <form className="card auth-panel form" onSubmit={submit} noValidate={false}>
            <Field label="E-posta">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  type="email"
                  autoComplete="username"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </Field>
            <Field label="Şifre">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" variant="primary" loading={busy} size="lg">
              Giriş yap
            </Button>
          </form>
          {signup ? (
            <p className="muted small auth-switch">
              Hesabınız yok mu? <Link to="/register">Kayıt olun</Link>; yönetici onayladığında giriş yapabilirsiniz.
              Şifrenizi unuttuysanız yönetici size bir sıfırlama bağlantısı oluşturabilir.
            </p>
          ) : (
            <p className="muted small">
              Hesabınız yok mu? MINDCORE'a yalnızca davetle katılınır; yöneticinizden davet bağlantısı isteyin. Şifrenizi
              unuttuysanız yönetici size bir sıfırlama bağlantısı oluşturabilir.
            </p>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}

/* ---------- Davet / şifre sıfırlama ---------- */

const MIN_PASSWORD = 10;

export function InviteAccept() {
  const { token = "" } = useParams();
  const { refresh, state } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState<{ status: "loading" } | { status: "invalid"; message: string } | { status: "ok"; data: InvitationInfo }>({
    status: "loading",
  });
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isReset = info.status === "ok" && info.data.kind === "reset";
  useTitle(isReset ? "Şifre sıfırlama" : "Daveti kabul et");

  useEffect(() => {
    let alive = true;
    api
      .invitation(token)
      .then((data) => {
        if (!alive) return;
        setInfo({ status: "ok", data });
        setDisplayName(data.displayName ?? "");
      })
      .catch((err) => {
        if (!alive) return;
        setInfo({
          status: "invalid",
          message:
            err instanceof ApiError && err.status === 404
              ? "Bu bağlantı geçersiz, daha önce kullanılmış ya da süresi dolmuş."
              : errorMessage(err),
        });
      });
    return () => {
      alive = false;
    };
  }, [token]);

  const pwError =
    touched && password.length > 0 && password.length < MIN_PASSWORD ? `Şifre en az ${MIN_PASSWORD} karakter olmalı.` : null;
  const confirmError = touched && confirm.length > 0 && confirm !== password ? "Şifreler eşleşmiyor." : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (password.length < MIN_PASSWORD) return setError(`Şifre en az ${MIN_PASSWORD} karakter olmalı.`);
    if (password !== confirm) return setError("Şifreler eşleşmiyor.");
    setBusy(true);
    try {
      await api.acceptInvitation(token, {
        password,
        ...(!isReset && displayName.trim() ? { displayName: displayName.trim() } : {}),
      });
      await refresh();
      navigate(isReset ? "/dashboard" : "/welcome", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <PublicLayout>
      <div className="auth-wrap">
        <div className="auth-card">
          {info.status === "loading" && (
            <div className="state state-center" aria-busy="true">
              <span className="spinner" aria-hidden="true" />
              <span>Bağlantı kontrol ediliyor…</span>
            </div>
          )}

          {info.status === "invalid" && (
            <>
              <div>
                <h1>Bu davet ya da sıfırlama bağlantısı kullanılamıyor</h1>
                <p className="lede">{info.message}</p>
              </div>
              <Alert tone="info">
                Davet bağlantıları 7 gün, şifre sıfırlama bağlantıları 24 saat geçerlidir ve yalnızca bir kez kullanılabilir.
                Yöneticinizden yeni bir bağlantı isteyin.
              </Alert>
              <div className="row">
                <Link className="btn" to="/login">
                  Girişe dön
                </Link>
              </div>
            </>
          )}

          {info.status === "ok" && (
            <>
              <div>
                <h1>{isReset ? "Yeni şifre belirleyin" : "MINDCORE'a hoş geldiniz"}</h1>
                <p className="lede">
                  {isReset
                    ? "Yeni şifre kaydedildiğinde diğer cihazlardaki oturumlarınız ve bağlı uygulamalarınız kapatılır; araçları yeniden onaylamanız gerekir."
                    : "Hesabınızı etkinleştirmek için adınızı ve şifrenizi belirleyin."}
                </p>
              </div>
              {state.status === "authenticated" && (
                <Alert tone="warn">
                  Şu an {state.me.user.email} olarak oturum açıksınız. Devam ederseniz bu bağlantının hesabına geçersiniz.
                </Alert>
              )}
              {error && <Alert tone="error">{error}</Alert>}
              <form className="card auth-panel form" onSubmit={submit}>
                <div className="field">
                  <span className="field-label">E-posta</span>
                  <span>{info.data.email}</span>
                </div>
                {!isReset && (
                  <Field label="Adınız" hint="Ekip arkadaşlarınız sizi bu adla görür.">
                    {(p) => (
                      <input
                        {...p}
                        className="input"
                        autoComplete="name"
                        maxLength={120}
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                      />
                    )}
                  </Field>
                )}
                <Field label={isReset ? "Yeni şifre" : "Şifre"} hint={`En az ${MIN_PASSWORD} karakter.`} error={pwError}>
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={MIN_PASSWORD}
                      autoFocus={isReset}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={() => setTouched(true)}
                    />
                  )}
                </Field>
                <Field label="Şifre (tekrar)" error={confirmError}>
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      required
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                      onBlur={() => setTouched(true)}
                    />
                  )}
                </Field>
                <Button type="submit" variant="primary" size="lg" loading={busy}>
                  {isReset ? "Şifreyi kaydet" : "Hesabı etkinleştir"}
                </Button>
                <p className="muted small">Bağlantının son geçerlilik zamanı: {formatDateTime(info.data.expiresAt)}</p>
              </form>
            </>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}

export function NotFound() {
  useTitle("Sayfa bulunamadı");
  return (
    <PublicLayout>
      <div className="auth-wrap">
        <div className="auth-card">
          <div>
            <h1>Sayfa bulunamadı</h1>
            <p className="lede">Aradığınız adres yok ya da görme yetkiniz bulunmuyor.</p>
          </div>
          <div className="row">
            <Link className="btn btn-primary" to="/">
              Ana sayfaya dön
            </Link>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
