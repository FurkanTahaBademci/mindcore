import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { api, ApiError, errorMessage, type OAuthRequest } from "../lib/api.tsx";
import { useAuth } from "../lib/auth.tsx";
import { formatDateTime } from "../lib/format.tsx";
import { useTitle } from "../lib/hooks.tsx";
import { FullscreenLoader } from "../components/Layout.tsx";
import { Alert, Button, Icon, type IconName } from "../components/ui.tsx";
import { PublicLayout } from "./Public.tsx";

/** Bilinen yerel / uygulama yönlendirmeleri; diğerleri bir web sitesidir ve daha dikkatli bakılmalıdır. */
function describeHost(host: string): { label: string; tone: "info" | "warn" } {
  const h = host.toLowerCase();
  if (h === "localhost" || h.startsWith("localhost:") || h.startsWith("127.0.0.1") || h.startsWith("[::1]")) {
    return { label: "Bu bilgisayarda çalışan bir uygulama", tone: "info" };
  }
  if (/^[a-z][a-z0-9+.-]*:$/.test(h) || !h.includes(".")) {
    return { label: "Bilgisayarınızda kurulu bir uygulama", tone: "info" };
  }
  return { label: "Bir web sitesi", tone: "warn" };
}

/** OAuth onay ekranı: bir yapay zekâ aracı MCP üzerinden hafızaya erişmek istiyor. */
export function Consent() {
  const { id = "" } = useParams();
  const { state, user, logout } = useAuth();
  const navigate = useNavigate();
  const [req, setReq] = useState<
    { status: "loading" } | { status: "invalid"; message: string } | { status: "ok"; data: OAuthRequest }
  >({ status: "loading" });
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTitle("Bağlantı onayı");

  const authed = state.status === "authenticated";
  useEffect(() => {
    if (!authed) return;
    let alive = true;
    api
      .oauthRequest(id)
      .then((data) => alive && setReq({ status: "ok", data }))
      .catch((err) => {
        if (!alive) return;
        setReq({
          status: "invalid",
          message:
            err instanceof ApiError && err.status === 404
              ? "Bu bağlantı isteği geçersiz, süresi dolmuş ya da zaten kullanılmış. Aracınızdan bağlanmayı yeniden başlatın."
              : errorMessage(err),
        });
      });
    return () => {
      alive = false;
    };
  }, [id, authed]);

  if (state.status === "loading") return <FullscreenLoader />;
  if (state.status === "error") {
    return (
      <PublicLayout>
        <div className="auth-wrap">
          <div className="auth-card">
            <Alert tone="error">{state.message}</Alert>
          </div>
        </div>
      </PublicLayout>
    );
  }
  if (state.status === "anonymous") {
    return <Navigate to={`/login?next=${encodeURIComponent(`/connect/${id}`)}`} replace />;
  }

  async function decide(kind: "approve" | "deny") {
    setBusy(kind);
    setError(null);
    try {
      const { redirectUrl } = kind === "approve" ? await api.oauthApprove(id) : await api.oauthDeny(id);
      window.location.assign(redirectUrl);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  }

  return (
    <PublicLayout>
      <div className="auth-wrap">
        <div className="auth-card">
          {req.status === "loading" && (
            <div className="state state-center" aria-busy="true">
              <span className="spinner" aria-hidden="true" />
              <span>Bağlantı isteği yükleniyor…</span>
            </div>
          )}

          {req.status === "invalid" && (
            <>
              <div>
                <h1>Bağlantı isteği kullanılamıyor</h1>
                <p className="lede">{req.message}</p>
              </div>
              <div className="row">
                <Link className="btn" to="/connect">
                  Araç bağla
                </Link>
                <Link className="btn btn-ghost" to="/dashboard">
                  Panele git
                </Link>
              </div>
            </>
          )}

          {req.status === "ok" && (
            <ConsentCard
              req={req.data}
              email={user?.email ?? ""}
              busy={busy}
              error={error}
              onApprove={() => void decide("approve")}
              onDeny={() => void decide("deny")}
              onSwitch={async () => {
                await logout();
                navigate(`/login?next=${encodeURIComponent(`/connect/${id}`)}`, { replace: true });
              }}
            />
          )}
        </div>
      </div>
    </PublicLayout>
  );
}

const SCOPE_PERMISSIONS: Record<string, { icon: IconName; text: string }[]> = {
  mcp: [
    { icon: "search", text: "Hafızada arama ve bağlam getirme" },
    { icon: "memory", text: "Hafızaya yeni kayıt ekleme (otomatik kaydetme dahil)" },
    { icon: "folder", text: "Projelerinizi listeleme" },
  ],
};

function scopePermissions(scopes: string[]) {
  const list = (scopes.length ? scopes : ["mcp"]).flatMap(
    (s) => SCOPE_PERMISSIONS[s] ?? [{ icon: "info" as IconName, text: `Bilinmeyen izin: ${s}` }],
  );
  return list;
}

function ConsentCard({
  req,
  email,
  busy,
  error,
  onApprove,
  onDeny,
  onSwitch,
}: {
  req: OAuthRequest;
  email: string;
  busy: "approve" | "deny" | null;
  error: string | null;
  onApprove: () => void;
  onDeny: () => void;
  onSwitch: () => void;
}) {
  const host = describeHost(req.redirectHost);
  return (
    <>
      <div>
        <h1>“{req.client.name}” adlı uygulama bağlanmak istiyor</h1>
        {req.verified && req.clientIdHost ? (
          <p className="small" style={{ marginTop: 6 }}>
            <span
              className="badge"
              style={{ color: "var(--ok)", background: "var(--ok-soft)", borderColor: "transparent" }}
              title="Uygulama adı bu alan adında yayımlanan istemci belgesinden alındı.">
              <Icon name="check" size={14} /> Doğrulanmış alan adı: {req.clientIdHost}
            </span>
          </p>
        ) : (
          <p className="small muted" style={{ marginTop: 6 }}>
            Uygulama adı uygulamanın kendisi tarafından bildirilir.
          </p>
        )}
        <p className="lede">
          Bu uygulama MINDCORE hafızanızı MCP üzerinden okuyup kayıt ekleyebilecek. Yalnızca sizin görebildiğiniz kayıtlara
          erişir; şifrenizi ve hesap ayarlarınızı göremez.
        </p>
      </div>

      <div className="card consent">
        <div className="consent-row">
          <span className="consent-label">Onaydan sonra gidilecek adres</span>
          <strong className="consent-host mono">{req.redirectHost}</strong>
          <span className="small muted">{host.label}</span>
        </div>
        <div className="consent-row">
          <span className="consent-label">Bağlanacak hesap</span>
          <span>{email}</span>
          <button type="button" className="linkish small" onClick={onSwitch}>
            Başka bir hesapla bağlan
          </button>
        </div>
        <div className="consent-row">
          <span className="consent-label">Verilecek izinler</span>
          <ul className="consent-list">
            {scopePermissions(req.scopes).map((p) => (
              <li key={p.text}>
                <Icon name={p.icon} size={16} /> {p.text}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {host.tone === "warn" ? (
        <Alert tone="warn">
          Onaylarsanız <strong>{req.redirectHost}</strong> adresine dönülecek. Bu adresi siz başlatmadıysanız ya da
          tanımıyorsanız reddedin.
        </Alert>
      ) : (
        <p className="small muted">
          Bu isteği az önce bir araçtan siz başlatmadıysanız reddedin. Bağlı uygulamayı istediğiniz an “Araç bağla”
          sayfasından kaldırabilirsiniz.
        </p>
      )}

      {error && <Alert tone="error">{error}</Alert>}

      <div className="row consent-actions">
        {host.tone === "warn" ? (
          <>
            <Button variant="primary" size="lg" loading={busy === "deny"} disabled={!!busy} onClick={onDeny}>
              Reddet
            </Button>
            <Button size="lg" loading={busy === "approve"} disabled={!!busy} onClick={onApprove}>
              Yine de bağla
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" size="lg" loading={busy === "approve"} disabled={!!busy} onClick={onApprove}>
              Bağla
            </Button>
            <Button size="lg" loading={busy === "deny"} disabled={!!busy} onClick={onDeny}>
              Reddet
            </Button>
          </>
        )}
      </div>
      <p className="small muted">Bu istek {formatDateTime(req.expiresAt)} tarihine kadar geçerli.</p>
    </>
  );
}
