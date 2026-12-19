import { useState, type FormEvent } from "react";
import { api, errorMessage, type AdminStats, type AdminUser, type PendingInvitation } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, formatNumber, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle, type Async } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import {
  Alert,
  Button,
  ConfirmDialog,
  Empty,
  ErrorState,
  Field,
  Loading,
  SecretValue,
  StatusBadge,
  useToast,
} from "../components/ui.tsx";

type Action =
  | { type: "suspend" | "activate" | "make-admin" | "remove-admin" | "reset"; user: AdminUser }
  | { type: "revoke-invite"; invitation: PendingInvitation };

export function Admin() {
  useTitle("Yönetim");
  const me = useMe();
  const toast = useToast();
  const stats = useAsync<AdminStats>(() => api.adminStats(), []);
  const users = useAsync<AdminUser[]>(async () => (await api.adminUsers()).users, []);
  const invites = useAsync<PendingInvitation[]>(async () => (await api.adminInvitations()).invitations, []);

  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ title: string; url: string; note: string } | null>(null);

  function refreshAll() {
    void stats.reload();
    void users.reload();
    void invites.reload();
  }

  async function run() {
    if (!action) return;
    setBusy(true);
    setError(null);
    try {
      if (action.type === "revoke-invite") {
        await api.adminRevokeInvitation(action.invitation.id);
        toast("Bağlantı geri alındı");
      } else if (action.type === "reset") {
        const r = await api.adminResetLink(action.user.id);
        setLink({
          title: `${action.user.displayName || action.user.email} için şifre sıfırlama bağlantısı`,
          url: r.url,
          note: `${formatDateTime(r.expiresAt)} tarihine kadar geçerli, tek kullanımlık.`,
        });
      } else {
        const body =
          action.type === "suspend"
            ? { status: "suspended" as const }
            : action.type === "activate"
              ? { status: "active" as const }
              : { isAdmin: action.type === "make-admin" };
        await api.adminUpdateUser(action.user.id, body);
        toast(
          action.type === "suspend"
            ? "Kullanıcı askıya alındı"
            : action.type === "activate"
              ? "Kullanıcı yeniden etkinleştirildi"
              : action.type === "make-admin"
                ? "Yönetici yetkisi verildi"
                : "Yönetici yetkisi kaldırıldı",
        );
      }
      setAction(null);
      refreshAll();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const dialog = action ? describe(action) : null;
  const inviteList = invites.state.data ?? [];

  return (
    <div className="page">
      <PageHead title="Yönetim" lede="Kullanıcıları, davetleri ve sistemin genel durumunu buradan yönetin." />

      <StatsPanel state={stats.state} onRetry={stats.reload} />

      {link && (
        <section className="card card-pad stack" aria-live="polite">
          <div className="section-head">
            <h2 style={{ fontSize: "var(--step-1)" }}>{link.title}</h2>
            <Button size="sm" variant="ghost" onClick={() => setLink(null)}>
              Kapat
            </Button>
          </div>
          <SecretValue value={link.url} label={link.title} />
          <p className="small muted">
            {link.note} E-posta gönderilmez; bağlantıyı kişiye güvenli bir kanaldan siz iletin. Bu bağlantı bir daha
            gösterilmez.
          </p>
        </section>
      )}

      <InviteForm
        orgs={me.orgs}
        onInvited={(title, url, note) => {
          setLink({ title, url, note });
          refreshAll();
        }}
      />

      <section className="section" aria-labelledby="users">
        <div className="section-head">
          <h2 id="users">Kullanıcılar</h2>
          {users.state.status === "ready" && (
            <span className="muted small">{formatNumber(users.state.data.length)} kişi</span>
          )}
        </div>
        {users.state.status === "error" ? (
          <ErrorState message={users.state.error} onRetry={users.reload} />
        ) : !users.state.data ? (
          <div className="card">
            <Loading rows={5} />
          </div>
        ) : (
          <UsersTable
            users={users.state.data}
            selfId={me.user.id}
            invites={inviteList}
            onAction={(a) => {
              setError(null);
              setAction(a);
            }}
          />
        )}
      </section>

      <section className="section" aria-labelledby="invites">
        <div className="section-head">
          <h2 id="invites">Bekleyen bağlantılar</h2>
        </div>
        {invites.state.status === "error" ? (
          <ErrorState message={invites.state.error} onRetry={invites.reload} />
        ) : !invites.state.data ? (
          <div className="card">
            <Loading rows={2} />
          </div>
        ) : inviteList.length === 0 ? (
          <div className="card">
            <Empty title="Bekleyen davet ya da sıfırlama bağlantısı yok" />
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">E-posta</th>
                  <th scope="col">Tür</th>
                  <th scope="col">Oluşturan</th>
                  <th scope="col">Son geçerlilik</th>
                  <th scope="col" className="actions">
                    <span className="sr-only">İşlemler</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {inviteList.map((inv) => (
                  <tr key={inv.id}>
                    <td style={{ overflowWrap: "anywhere" }}>{inv.email}</td>
                    <td>
                      <span className="badge">{inv.kind === "reset" ? "Şifre sıfırlama" : "Davet"}</span>
                    </td>
                    <td className="muted">{inv.invitedBy?.displayName ?? "Komut satırı"}</td>
                    <td className="muted">{formatDateTime(inv.expiresAt)}</td>
                    <td className="actions">
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setError(null);
                          setAction({ type: "revoke-invite", invitation: inv });
                        }}
                      >
                        Geri al
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted">
          Bağlantının kendisi güvenlik gereği yalnızca oluşturulduğu an gösterilir. Kaybolan bir bağlantı için onu geri alıp
          yenisini oluşturun.
        </p>
      </section>

      <ConfirmDialog
        open={!!action}
        title={dialog?.title ?? ""}
        confirmLabel={dialog?.confirm ?? ""}
        tone={dialog?.tone}
        busy={busy}
        error={error}
        onConfirm={run}
        onClose={() => {
          setAction(null);
          setError(null);
        }}
      >
        {dialog?.body}
      </ConfirmDialog>
    </div>
  );
}

function describe(a: Action): { title: string; body: string; confirm: string; tone: "danger" | "primary" } {
  if (a.type === "revoke-invite") {
    return {
      title: `${a.invitation.email} için bağlantı geri alınsın mı?`,
      body:
        a.invitation.kind === "reset"
          ? "Sıfırlama bağlantısı artık çalışmaz. Kullanıcının mevcut şifresi değişmez."
          : "Davet bağlantısı artık çalışmaz. Gerekirse yeniden davet edebilirsiniz.",
      confirm: "Geri al",
      tone: "danger",
    };
  }
  const name = a.user.displayName || a.user.email;
  switch (a.type) {
    case "suspend":
      return {
        title: `${name} askıya alınsın mı?`,
        body: "Panel oturumları, API anahtarları ve MCP bağlantısı hemen çalışmaz olur. Kayıtları silinmez; dilediğiniz an yeniden etkinleştirebilirsiniz.",
        confirm: "Askıya al",
        tone: "danger",
      };
    case "activate":
      return {
        title: `${name} yeniden etkinleştirilsin mi?`,
        body: "Kullanıcı mevcut şifresi ve API anahtarlarıyla tekrar erişebilir.",
        confirm: "Etkinleştir",
        tone: "primary",
      };
    case "make-admin":
      return {
        title: `${name} platform yöneticisi yapılsın mı?`,
        body: "Yöneticiler tüm kullanıcıları görür, davet eder, askıya alır ve yetki verebilir.",
        confirm: "Yönetici yap",
        tone: "primary",
      };
    case "remove-admin":
      return {
        title: `${name} için yönetici yetkisi kaldırılsın mı?`,
        body: "Kullanıcı normal hesap olarak devam eder; kayıtları ve organizasyon rolleri değişmez.",
        confirm: "Yetkiyi kaldır",
        tone: "danger",
      };
    case "reset":
      return {
        title: `${name} için şifre sıfırlama bağlantısı oluşturulsun mu?`,
        body: "24 saat geçerli, tek kullanımlık bir bağlantı üretilir. Kullanıcı yeni şifre belirleyene kadar mevcut şifresi çalışmaya devam eder.",
        confirm: "Bağlantı oluştur",
        tone: "primary",
      };
  }
}

function StatsPanel({ state, onRetry }: { state: Async<AdminStats>; onRetry: () => void }) {
  if (state.status === "error") return <ErrorState message={state.error} onRetry={onRetry} />;
  const s = state.data;
  const cell = (label: string, value: number | undefined, sub?: string) => (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {value === undefined ? (
        <span className="skeleton" style={{ width: "40%", height: 28 }} />
      ) : (
        <span className="stat-value">{formatNumber(value)}</span>
      )}
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
  return (
    <div className="stats" aria-busy={!s}>
      {cell(
        "Kullanıcılar",
        s?.users.total,
        s ? `${s.users.active} aktif, ${s.users.invited} davetli, ${s.users.suspended} askıda` : undefined,
      )}
      {cell("Yöneticiler", s?.users.admins)}
      {cell("Organizasyonlar", s?.orgs)}
      {cell("Projeler", s?.projects)}
      {cell("Kayıtlar", s?.memories)}
      {cell("API anahtarları", s?.apiKeys)}
    </div>
  );
}

function UsersTable({
  users,
  selfId,
  invites,
  onAction,
}: {
  users: AdminUser[];
  selfId: string;
  invites: PendingInvitation[];
  onAction: (a: Action) => void;
}) {
  if (users.length === 0) {
    return (
      <div className="card">
        <Empty title="Henüz kullanıcı yok" />
      </div>
    );
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Kullanıcı</th>
            <th scope="col">Durum</th>
            <th scope="col">Son giriş</th>
            <th scope="col" className="num">
              Kayıt
            </th>
            <th scope="col" className="num">
              Anahtar
            </th>
            <th scope="col" className="actions">
              <span className="sr-only">İşlemler</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const self = u.id === selfId;
            const pending = invites.find((i) => i.email.toLowerCase() === u.email.toLowerCase() && i.kind === "invite");
            return (
              <tr key={u.id}>
                <td>
                  <div style={{ fontWeight: 600 }}>
                    {u.displayName || "—"} {self && <span className="muted small">(siz)</span>}
                  </div>
                  <div className="small muted" style={{ overflowWrap: "anywhere" }}>
                    {u.email}
                  </div>
                </td>
                <td>
                  <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <StatusBadge status={u.status} />
                    {u.isAdmin && <span className="badge badge-admin">Yönetici</span>}
                  </div>
                </td>
                <td className="muted" title={u.lastLoginAt ? formatDateTime(u.lastLoginAt) : undefined}>
                  {u.lastLoginAt ? formatRelative(u.lastLoginAt) : "Hiç"}
                </td>
                <td className="num">{formatNumber(u.memoryCount)}</td>
                <td className="num">{formatNumber(u.apiKeyCount)}</td>
                <td className="actions">
                  {self ? (
                    <span className="small muted">Kendi hesabınız</span>
                  ) : (
                    <div className="row" style={{ justifyContent: "flex-end", gap: 6, flexWrap: "nowrap" }}>
                      {u.status === "active" && (
                        <Button size="sm" variant="ghost" onClick={() => onAction({ type: "reset", user: u })}>
                          Sıfırlama bağlantısı
                        </Button>
                      )}
                      {u.status !== "invited" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onAction({ type: u.isAdmin ? "remove-admin" : "make-admin", user: u })}
                        >
                          {u.isAdmin ? "Yöneticilikten çıkar" : "Yönetici yap"}
                        </Button>
                      )}
                      {u.status === "active" && (
                        <Button size="sm" variant="danger" onClick={() => onAction({ type: "suspend", user: u })}>
                          Askıya al
                        </Button>
                      )}
                      {u.status === "suspended" && (
                        <Button size="sm" variant="primary" onClick={() => onAction({ type: "activate", user: u })}>
                          Etkinleştir
                        </Button>
                      )}
                      {u.status === "invited" &&
                        (pending ? (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => onAction({ type: "revoke-invite", invitation: pending })}
                          >
                            Daveti geri al
                          </Button>
                        ) : (
                          <span className="small muted">Davet süresi dolmuş; yeniden davet edin</span>
                        ))}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InviteForm({
  orgs,
  onInvited,
}: {
  orgs: { id: string; name: string }[];
  onInvited: (title: string, url: string, note: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [orgId, setOrgId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.adminInvite({
        email: email.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(isAdmin ? { isAdmin: true } : {}),
        ...(orgId ? { orgId } : {}),
      });
      onInvited(
        `${r.invitation.email} için davet bağlantısı`,
        r.url,
        `${formatDateTime(r.invitation.expiresAt)} tarihine kadar geçerli, tek kullanımlık.`,
      );
      setEmail("");
      setDisplayName("");
      setIsAdmin(false);
      setOrgId("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" aria-labelledby="invite">
      <div className="section-head">
        <h2 id="invite">Kullanıcı davet et</h2>
      </div>
      <form className="card card-pad form" onSubmit={submit}>
        <p className="small muted">
          Davet e-postası gönderilmez. Oluşan bağlantıyı kopyalayıp kişiye kendiniz iletin; bağlantı 7 gün geçerlidir.
        </p>
        {error && <Alert tone="error">{error}</Alert>}
        <div className="form-grid">
          <Field label="E-posta">
            {(p) => (
              <input
                {...p}
                className="input"
                type="email"
                required
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>
          <Field label="Ad (isteğe bağlı)" hint="Kullanıcı kabul ederken değiştirebilir.">
            {(p) => (
              <input
                {...p}
                className="input"
                maxLength={120}
                autoComplete="off"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            )}
          </Field>
          <Field label="Organizasyon" hint="Seçmezseniz kullanıcıya kişisel bir organizasyon açılır.">
            {(p) => (
              <select {...p} className="select" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                <option value="">Kişisel organizasyon</option>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} (üye olarak)
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
          <span>
            Platform yöneticisi olarak davet et
            <span className="field-hint" style={{ display: "block" }}>
              Yöneticiler tüm kullanıcıları yönetebilir.
            </span>
          </span>
        </label>
        <div className="form-actions">
          <Button type="submit" variant="primary" icon="link" loading={busy} disabled={!email.trim()}>
            Davet bağlantısı oluştur
          </Button>
        </div>
      </form>
    </section>
  );
}
