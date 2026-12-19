import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { api, ApiError, errorMessage } from "../lib/api.tsx";
import { useAuth } from "../lib/auth.tsx";
import { useTitle } from "../lib/hooks.tsx";
import { MIN_PASSWORD, passwordStrength, useRegistrationMode } from "../lib/registration.tsx";
import { FullscreenLoader } from "../components/Layout.tsx";
import { Alert, Button, Field } from "../components/ui.tsx";
import { PublicLayout } from "./Public.tsx";

const NOTE_MAX = 500;

/**
 * Kayıt ol (REGISTRATION_MODE=approval). Hesap yönetici onayıyla etkinleşir; e-posta
 * doğrulaması yoktur. Sunucunun yanıtı e-postanın kayıtlı olup olmadığını söylemez, bu
 * yüzden başarı ekranı da her durumda aynıdır.
 */
export function Register() {
  const { state } = useAuth();
  const mode = useRegistrationMode();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useTitle(done ? "Başvurunuz alındı" : "Kayıt ol");

  if (state.status === "loading" || mode === null) return <FullscreenLoader />;
  if (state.status === "authenticated") return <Navigate to="/dashboard" replace />;

  if (mode !== "approval") {
    return (
      <PublicLayout>
        <div className="auth-wrap">
          <div className="auth-card">
            <div>
              <h1>Kayıt kapalı</h1>
              <p className="lede">
                Bu MINDCORE sunucusunda hesaplar yalnızca yöneticinin davetiyle açılır. Yöneticinizden davet bağlantısı isteyin.
              </p>
            </div>
            <div className="row">
              <Link className="btn btn-primary" to="/login">
                Girişe dön
              </Link>
            </div>
          </div>
        </div>
      </PublicLayout>
    );
  }

  if (done) {
    return (
      <PublicLayout>
        <div className="auth-wrap">
          <div className="auth-card signup-done">
            <div>
              <h1>Başvurunuz alındı</h1>
              <p className="lede">Yönetici onayladığında giriş yapabilirsiniz.</p>
            </div>
            <Alert tone="ok">
              <strong>{done}</strong> adresiyle başvurdunuz. Onaydan sonra bu e-posta ve belirlediğiniz şifreyle girin.
            </Alert>
            <div className="card auth-panel stack">
              <h2 style={{ fontSize: "var(--step-0)" }}>Bundan sonra</h2>
              <ol>
                <li>Yönetici başvurunuzu panelde görür ve onaylar. E-posta gönderilmez; onaylandığını yöneticinizden öğrenebilirsiniz.</li>
                <li>Onaydan önce giriş yapmayı denerseniz "onay bekliyor" uyarısı görürsünüz.</li>
                <li>Onaydan sonra giriş yapın ve araçlarınızı bağlayın.</li>
              </ol>
            </div>
            <div className="row">
              <Link className="btn btn-primary" to="/login">
                Giriş sayfasına git
              </Link>
              <Link className="btn btn-ghost" to="/">
                Ana sayfa
              </Link>
            </div>
          </div>
        </div>
      </PublicLayout>
    );
  }

  const strength = passwordStrength(password);
  const pwError =
    touched && password.length > 0 && password.length < MIN_PASSWORD ? `Şifre en az ${MIN_PASSWORD} karakter olmalı.` : null;
  const confirmError = touched && confirm.length > 0 && confirm !== password ? "Şifreler eşleşmiyor." : null;
  const noteError = note.length > NOTE_MAX ? `Not en fazla ${NOTE_MAX} karakter olabilir.` : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    const fail = (msg: string) => {
      setError(msg);
      requestAnimationFrame(() => errorRef.current?.focus());
    };
    if (!displayName.trim()) return fail("Adınızı yazın.");
    if (!email.trim()) return fail("E-posta adresinizi yazın.");
    if (password.length < MIN_PASSWORD) return fail(`Şifre en az ${MIN_PASSWORD} karakter olmalı.`);
    if (password !== confirm) return fail("Şifreler eşleşmiyor.");
    if (noteError) return fail(noteError);
    setBusy(true);
    try {
      const trimmedEmail = email.trim();
      await api.register({
        email: trimmedEmail,
        displayName: displayName.trim(),
        password,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setPassword("");
      setConfirm("");
      setDone(trimmedEmail);
      window.scrollTo(0, 0);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.code === "registration_closed") {
        fail("Kayıt şu anda kapalı; hesaplar yalnızca davetle açılıyor.");
      } else if (err instanceof ApiError && err.status === 400) {
        fail(`Bilgileri kontrol edin: ${err.message}`);
      } else {
        fail(errorMessage(err));
      }
    }
  }

  return (
    <PublicLayout
      head={
        <Link className="btn btn-sm" to="/login">
          Giriş yap
        </Link>
      }
    >
      <div className="auth-wrap">
        <div className="auth-card">
          <div>
            <h1>Kayıt ol</h1>
            <p className="lede">
              Başvurunuzu gönderin; yönetici onayladığında aynı e-posta ve şifreyle giriş yapabilirsiniz.
            </p>
          </div>
          {error && (
            <div ref={errorRef} tabIndex={-1} style={{ outline: "none" }}>
              <Alert tone="error">{error}</Alert>
            </div>
          )}
          <form className="card auth-panel form signup-form" onSubmit={submit} noValidate>
            <Field label="Adınız" hint="Yönetici ve ekip arkadaşlarınız sizi bu adla görür.">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  autoComplete="name"
                  required
                  autoFocus
                  maxLength={120}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              )}
            </Field>
            <Field label="E-posta">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Şifre"
              hint={
                <>
                  <span className="pw-meter" data-level={strength.level} aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span aria-live="polite">
                    {strength.label || `En az ${MIN_PASSWORD} karakter. Uzun bir parola cümlesi en iyisidir.`}
                  </span>
                </>
              }
              error={pwError}
            >
              {(p) => (
                <input
                  {...p}
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={MIN_PASSWORD}
                  maxLength={256}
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
                  maxLength={256}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  onBlur={() => setTouched(true)}
                />
              )}
            </Field>
            <Field
              label="MINDCORE'u ne için kullanacaksınız? (isteğe bağlı)"
              hint={
                <span className="char-count">
                  Yalnızca yönetici görür. {note.length} / {NOTE_MAX}
                </span>
              }
              error={noteError}
            >
              {(p) => (
                <textarea
                  {...p}
                  className="textarea"
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" variant="primary" size="lg" loading={busy}>
              Başvuruyu gönder
            </Button>
          </form>
          <p className="muted small auth-switch">
            Zaten hesabınız var mı? <Link to="/login">Giriş yapın</Link>
          </p>
        </div>
      </div>
    </PublicLayout>
  );
}
