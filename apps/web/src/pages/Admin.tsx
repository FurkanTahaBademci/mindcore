import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  errorMessage,
  type AdminStats,
  type AdminUser,
  type PendingInvitation,
  type Registration,
} from "../lib/api.tsx";
import { setPendingCount, useRegistrationMode } from "../lib/registration.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, formatNumber, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle, type Async } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { AdminConnections } from "../components/AdminConnections.tsx";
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
  | { type: "revoke-invite"; invitation: PendingInvitation }
  | { type: "reject"; registration: RegistrationRef }
  | { type: "approve-rejected"; registration: RegistrationRef };

type RegistrationRef = Pick<Registration, "id" | "email" | "displayName">;

export function Admin() {
  useTitle("Yönetim");
  const me = useMe();
  const toast = useToast();
  const stats = useAsync<AdminStats>(() => api.adminStats(), []);
  const users = useAsync<AdminUser[]>(async () => (await api.adminUsers()).users, []);
  const invites = useAsync<PendingInvitation[]>(async () => (await api.adminInvitations()).invitations, []);
  const regs = useAsync<Registration[]>(async () => (await api.adminRegistrations()).registrations, []);
  const registrationMode = useRegistrationMode();
  const [approving, setApproving] = useState<string | null>(null);
  const [regError, setRegError] = useState<string | null>(null);

  // Menüdeki "onay bekleyen" rozeti bu listeyle aynı kalsın.
  useEffect(() => {
    if (regs.state.status === "ready") setPendingCount(regs.state.data.length);
  }, [regs.state]);

  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ title: string; url: string; note: string } | null>(null);
  // Bağlantılar bölümünün kullanıcı filtresi (kullanıcılar tablosundaki sayıya tıklayınca dolar).
  const [connUserId, setConnUserId] = useState("");
  const [prefill, setPrefill] = useState<{ seq: number; email: string; displayName: string; isAdmin: boolean } | null>(
    null,
  );

  function refreshAll() {
    void stats.reload();
    void users.reload();
    void invites.reload();
    void regs.reload();
  }

  async function approve(r: Registration) {
    setApproving(r.id);
    setRegError(null);
    try {
      await api.adminApproveRegistration(r.id);
      toast(`${r.displayName || r.email} onaylandı; artık giriş yapabilir`);
      refreshAll();
    } catch (err) {
      setRegError(errorMessage(err));
      void regs.reload();
    } finally {
      setApproving(null);
    }
  }

  async function run() {
    if (!action) return;
    setBusy(true);
    setError(null);
    try {
      if (action.type === "reject") {
        await api.adminRejectRegistration(action.registration.id);
        toast("Başvuru reddedildi");
      } else if (action.type === "approve-rejected") {
        await api.adminApproveRegistration(action.registration.id);
        toast(`${action.registration.displayName || action.registration.email} onaylandı; artık giriş yapabilir`);
      } else if (action.type === "revoke-invite") {
        await api.adminRevokeInvitation(action.invitation.id);
        toast(action.invitation.kind === "reset" ? "Sıfırlama bağlantısı geri alındı" : "Davet geri alındı");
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
                ? "Platform yöneticisi yetkisi verildi"
                : "Platform yöneticisi yetkisi kaldırıldı",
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
      <PageHead title="Yönetim" lede="Kullanıcıları, başvuruları, davetleri ve sistemin genel durumunu buradan yönetin." />

      <PendingRegistrations
        state={regs.state}
        mode={registrationMode}
        approving={approving}
        error={regError}
        onRetry={regs.reload}
        onApprove={approve}
        onReject={(r) => {
          setError(null);
          setAction({ type: "reject", registration: r });
        }}
      />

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
        key={prefill?.seq ?? 0}
        initial={prefill ?? undefined}
        orgs={me.orgs.filter((o) => o.role === "owner" || o.role === "admin")}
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
            onReinvite={(u) => {
              setPrefill((p) => ({ seq: (p?.seq ?? 0) + 1, email: u.email, displayName: u.displayName, isAdmin: u.isAdmin }));
              document.getElementById("invite")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            onAction={(a) => {
              setError(null);
              setAction(a);
            }}
            onShowConnections={(u) => {
              setConnUserId(u.id);
              document.getElementById("connections")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
        )}
      </section>

      <AdminConnections
        users={users.state.data ?? []}
        userId={connUserId}
        onUserIdChange={setConnUserId}
        onChanged={() => {
          void stats.reload();
          void users.reload();
        }}
      />

      <section className="section" aria-labelledby="invites">
        <div className="section-head">
          <h2 id="invites">Bekleyen davetler ve sıfırlamalar</h2>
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
                    <td className="muted" data-label="Oluşturan">{inv.invitedBy?.displayName ?? "Komut satırı"}</td>
                    <td className="muted" data-label="Son geçerlilik">{formatDateTime(inv.expiresAt)}</td>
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
  if (a.type === "reject") {
    return {
      title: `${a.registration.displayName || a.registration.email} başvurusu reddedilsin mi?`,
      body: "Kişi giriş yapamaz; girişte başvurusunun onaylanmadığını görür. Kayıt silinmez: aynı e-postayla yeniden başvurabilir ya da sonradan Kullanıcılar listesinden onaylayabilirsiniz.",
      confirm: "Reddet",
      tone: "danger",
    };
  }
  if (a.type === "approve-rejected") {
    return {
      title: `${a.registration.displayName || a.registration.email} onaylansın mı?`,
      body: "Daha önce reddedilen bu hesap etkinleşir ve başvururken belirlediği şifreyle hemen giriş yapabilir. Kişisel bir organizasyon açılır.",
      confirm: "Onayla",
      tone: "primary",
    };
  }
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
        body: "Panel oturumları ve uygulama bağlantıları hemen kapanır. Kayıtları silinmez; dilediğiniz an yeniden etkinleştirebilirsiniz.",
        confirm: "Askıya al",
        tone: "danger",
      };
    case "activate":
      return {
        title: `${name} yeniden etkinleştirilsin mi?`,
        body: "Kullanıcı mevcut şifresiyle tekrar giriş yapabilir. Askıya alınırken kaldırılan uygulama bağlantılarını yeniden onaylaması gerekir.",
        confirm: "Etkinleştir",
        tone: "primary",
      };
    case "make-admin":
      return {
        title: `${name} platform yöneticisi yapılsın mı?`,
        body: "Platform yöneticileri tüm kullanıcıları görür, davet eder, askıya alır ve yetki verebilir.",
        confirm: "Platform yöneticisi yap",
        tone: "primary",
      };
    case "remove-admin":
      return {
        title: `${name} için platform yöneticisi yetkisi kaldırılsın mı?`,
        body: "Kullanıcı normal hesap olarak devam eder; kayıtları ve organizasyon rolleri değişmez.",
        confirm: "Yetkiyi kaldır",
        tone: "danger",
      };
    case "reset":
      return {
        title: `${name} için şifre sıfırlama bağlantısı oluşturulsun mu?`,
        body: "24 saat geçerli, tek kullanımlık bir bağlantı üretilir. Kullanıcı yeni şifre belirleyene kadar mevcut şifresi çalışmaya devam eder; yeni şifreyle birlikte bağlı uygulamaları da kapanır.",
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
      {!s ? (
        <span className="skeleton" style={{ width: "40%", height: 28 }} />
      ) : value === undefined ? (
        <span className="stat-value">—</span>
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
        s
          ? `${s.users.active} aktif, ${s.users.invited} davetli, ${s.users.suspended} askıda` +
              (s.users.pending ? `, ${s.users.pending} onay bekliyor` : "")
          : undefined,
      )}
      {cell("Platform yöneticileri", s?.users.admins)}
      {cell("Organizasyonlar", s?.orgs)}
      {cell("Projeler", s?.projects)}
      {cell("Kayıtlar", s?.memories)}
      {cell(
        "Bağlı uygulamalar",
        s?.oauthGrants,
        s?.connectedUsers !== undefined ? `${formatNumber(s.connectedUsers)} kullanıcıda` : undefined,
      )}
    </div>
  );
}

function PendingRegistrations({
  state,
  mode,
  approving,
  error,
  onRetry,
  onApprove,
  onReject,
}: {
  state: Async<Registration[]>;
  mode: "approval" | "invite" | null;
  approving: string | null;
  error: string | null;
  onRetry: () => void;
  onApprove: (r: Registration) => void;
  onReject: (r: Registration) => void;
}) {
  const list = state.data ?? [];
  // Davet modunda ve bekleyen yoksa bölüm hiç gösterilmez.
  if (mode !== "approval" && list.length === 0 && state.status !== "error") return null;
  return (
    <section className="section" aria-labelledby="registrations">
      <div className="section-head">
        <h2 id="registrations">
          Onay bekleyenler{" "}
          {list.length > 0 && (
            <span className="badge badge-pending" aria-label={`${list.length} başvuru`}>
              {formatNumber(list.length)}
            </span>
          )}
        </h2>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {state.status === "error" ? (
        <ErrorState message={state.error} onRetry={onRetry} />
      ) : !state.data ? (
        <div className="card">
          <Loading rows={2} />
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <Empty title="Onay bekleyen başvuru yok">
            Kayıt sayfasından gelen başvurular burada görünür. Onayladığınız kişi başvururken belirlediği şifreyle hemen
            giriş yapabilir.
          </Empty>
        </div>
      ) : (
        <ul className="reg-list">
          {list.map((r) => (
            <li key={r.id} className="card card-pad reg-item">
              <div>
                <div className="reg-who">{r.displayName}</div>
                <div className="small muted reg-meta">
                  {r.email} · <span title={formatDateTime(r.appliedAt)}>{formatRelative(r.appliedAt)} başvurdu</span>
                  {r.applicationCount > 1 && <> · {r.applicationCount}. başvurusu (önceden reddedildi)</>}
                </div>
              </div>
              <div className="reg-actions">
                <Button
                  size="sm"
                  variant="primary"
                  icon="check"
                  loading={approving === r.id}
                  disabled={approving !== null && approving !== r.id}
                  onClick={() => onApprove(r)}
                  aria-label={`${r.displayName} (${r.email}) başvurusunu onayla`}
                >
                  Onayla
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={approving === r.id}
                  onClick={() => onReject(r)}
                  aria-label={`${r.displayName} (${r.email}) başvurusunu reddet`}
                >
                  Reddet
                </Button>
              </div>
              {r.note ? (
                <p className="reg-note small">
                  <span className="sr-only">Başvuru notu: </span>
                  {r.note}
                </p>
              ) : (
                <p className="small muted" style={{ gridColumn: "1 / -1", margin: 0 }}>
                  Not bırakmadı.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length > 0 && (
        <p className="small muted">
          E-posta adresleri doğrulanmaz; onaylamadan önce kişinin gerçekten o adresin sahibi olduğundan emin olun.
        </p>
      )}
    </section>
  );
}

function UsersTable({
  users,
  selfId,
  invites,
  onAction,
  onReinvite,
  onShowConnections,
}: {
  users: AdminUser[];
  selfId: string;
  invites: PendingInvitation[];
  onAction: (a: Action) => void;
  onReinvite: (u: AdminUser) => void;
  onShowConnections: (u: AdminUser) => void;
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
            <th scope="col">Son görülme</th>
            <th scope="col" className="num">
              Kayıt
            </th>
            <th scope="col" className="num">
              Bağlı uygulama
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
                  <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                    {u.displayName || u.email} {self && <span className="muted small">(siz)</span>}
                  </div>
                  {u.displayName && (
                    <div className="small muted" style={{ overflowWrap: "anywhere" }}>
                      {u.email}
                    </div>
                  )}
                </td>
                <td>
                  <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <StatusBadge status={u.status} />
                    {u.isAdmin && <span className="badge badge-admin">Platform yöneticisi</span>}
                  </div>
                </td>
                <LastSeenCell user={u} />
                <td className="num" data-label="Kayıt">{formatNumber(u.memoryCount)}</td>
                <td className="num" data-label="Bağlı uygulama">
                  {u.oauthGrantCount === undefined ? (
                    "—"
                  ) : u.oauthGrantCount === 0 ? (
                    formatNumber(0)
                  ) : (
                    <button
                      type="button"
                      className="conn-count"
                      onClick={() => onShowConnections(u)}
                      aria-label={`${u.displayName || u.email}: ${u.oauthGrantCount} bağlı uygulamayı göster`}
                    >
                      {formatNumber(u.oauthGrantCount)}
                    </button>
                  )}
                </td>
                <td className="actions">
                  {self ? (
                    <span className="small muted">Kendi hesabınız</span>
                  ) : (
                    <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                      {u.status === "active" && !u.isAdmin && (
                        <Button size="sm" variant="ghost" onClick={() => onAction({ type: "reset", user: u })}>
                          Sıfırlama bağlantısı
                        </Button>
                      )}
                      {u.status === "active" && u.isAdmin && (
                        <span className="small muted" title="Platform yöneticilerinin şifresi panelden sıfırlanamaz">
                          Yöneticiler için sunucuda <code>mindcore-admin invite-link</code>
                        </span>
                      )}
                      {(u.status === "active" || u.status === "suspended") && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onAction({ type: u.isAdmin ? "remove-admin" : "make-admin", user: u })}
                        >
                          {u.isAdmin ? "Yöneticilikten çıkar" : "Platform yöneticisi yap"}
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
                      {u.status === "pending" && (
                        <a className="small" href="#registrations">
                          Onay bekleyenlerde
                        </a>
                      )}
                      {u.status === "rejected" && (
                        <Button
                          size="sm"
                          onClick={() => onAction({ type: "approve-rejected", registration: u })}
                        >
                          Onayla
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
                          <Button size="sm" onClick={() => onReinvite(u)}>
                            Yeniden davet et
                          </Button>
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

/** Son görülme: son giriş, panel, uygulama ya da API anahtarı kullanımının en yenisi (yoksa son giriş). */
function LastSeenCell({ user: u }: { user: AdminUser }) {
  const seen = u.lastSeenAt !== undefined ? u.lastSeenAt : u.lastLoginAt;
  const detail = [
    seen ? `Son görülme: ${formatDateTime(seen)}` : null,
    u.lastLoginAt ? `Son giriş: ${formatDateTime(u.lastLoginAt)}` : "Hiç giriş yapmadı",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <td className="muted" data-label="Son görülme" title={detail}>
      {seen ? formatRelative(seen) : "Hiç"}
    </td>
  );
}

function InviteForm({
  orgs,
  onInvited,
  initial,
}: {
  orgs: { id: string; name: string }[];
  onInvited: (title: string, url: string, note: string) => void;
  initial?: { email: string; displayName: string; isAdmin: boolean };
}) {
  const [email, setEmail] = useState(initial?.email ?? "");
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");
  const [isAdmin, setIsAdmin] = useState(initial?.isAdmin ?? false);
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
{orgs.length > 0 && (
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
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
          <span>
            Platform yöneticisi olarak davet et
            <span className="field-hint" style={{ display: "block" }}>
              Platform yöneticileri tüm kullanıcıları yönetebilir.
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
