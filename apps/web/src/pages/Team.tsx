import { useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { ApiError, errorMessage, type Org, type OrgRole } from "../lib/api.tsx";
import { useAuth, useMe } from "../lib/auth.tsx";
import { formatRelative, ROLE_LABELS, slugify } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { TEAM_ROLE_LABELS, teamApi, type OrgInvite, type OrgMember, type TeamInfo, type TeamMember, type TeamRole } from "../lib/team-api.tsx";
import { PageHead } from "../components/Layout.tsx";
import { MyInvites } from "../components/MyInvites.tsx";
import { Alert, Button, ConfirmDialog, Empty, ErrorState, Field, Loading, StatusBadge, useToast } from "../components/ui.tsx";

const ORG_ROLES: OrgRole[] = ["member", "admin", "owner"];
const TEAM_ROLES: TeamRole[] = ["member", "maintainer"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

/* ---------- Ortak parçalar ---------- */

interface Question {
  title: string;
  body: ReactNode;
  confirm: string;
  tone?: "danger" | "primary";
  run: () => Promise<void>;
}

/** Onay penceresi: `ask` ile açılır; hata olursa pencere açık kalır ve nedeni gösterir. */
function useConfirm() {
  const [question, setQuestion] = useState<Question | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (!question) return;
    setBusy(true);
    setError(null);
    try {
      await question.run();
      setQuestion(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const dialog = (
    <ConfirmDialog
      open={!!question}
      title={question?.title ?? ""}
      confirmLabel={question?.confirm ?? ""}
      tone={question?.tone}
      busy={busy}
      error={error}
      onConfirm={run}
      onClose={() => {
        setQuestion(null);
        setError(null);
      }}
    >
      {question?.body}
    </ConfirmDialog>
  );
  return { ask: setQuestion, dialog };
}

/** Tek alanlı ad formu: ekip oluşturma ve yeniden adlandırma. */
function NameForm({
  label,
  initial = "",
  submitLabel,
  placeholder,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial?: string;
  submitLabel: string;
  placeholder?: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (!value) return;
    if (value === initial) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="team-inline" onSubmit={submit}>
      <Field label={label} error={error}>
        {(p) => (
          <input
            {...p}
            className="input"
            required
            autoFocus
            maxLength={120}
            placeholder={placeholder}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
        {submitLabel}
      </Button>
      <Button variant="ghost" disabled={busy} onClick={onCancel}>
        Vazgeç
      </Button>
    </form>
  );
}

function Who({ person, isMe }: { person: Pick<OrgMember, "displayName" | "email" | "status">; isMe: boolean }) {
  return (
    <div className="team-who">
      <div className="row">
        <strong>{person.displayName}</strong>
        {isMe && <span className="small muted">(siz)</span>}
        {person.status !== "active" && <StatusBadge status={person.status} />}
      </div>
      <div className="small muted">{person.email}</div>
    </div>
  );
}

/* ---------- Sayfa ---------- */

export function Team() {
  useTitle("Ekip");
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);

  const org = me.orgs.find((o) => o.id === params.get("org")) ?? me.orgs[0];
  const select = (id: string) => setParams({ org: id }, { replace: true });

  return (
    <div className="page">
      <PageHead
        title="Ekip"
        lede="Organizasyonunuzdaki kişileri ve ekipleri yönetin. Ekip kapsamıyla kaydedilenleri yalnızca o ekibin üyeleri görür."
        actions={
          !creating && (
            <Button icon="plus" onClick={() => setCreating(true)}>
              Yeni organizasyon
            </Button>
          )
        }
      />

      <MyInvites onJoined={select} />

      {creating && (
        <section className="section" aria-labelledby="new-org">
          <h2 id="new-org" style={{ fontSize: "var(--step-1)" }}>
            Yeni organizasyon
          </h2>
          <OrgForm
            onCancel={() => setCreating(false)}
            onCreated={async (created) => {
              await refresh();
              select(created.id);
              setCreating(false);
              toast(`“${created.name}” oluşturuldu`);
            }}
          />
        </section>
      )}

      {!org ? (
        <div className="card">
          <Empty title="Bir organizasyona üye değilsiniz">
            Yeni bir organizasyon oluşturabilir ya da yöneticinizden davet isteyebilirsiniz. Gelen davetler bu sayfada görünür.
          </Empty>
        </div>
      ) : (
        <OrgView key={org.id} org={org} orgs={me.orgs} onSelect={select} />
      )}
    </div>
  );
}

function OrgForm({ onCreated, onCancel }: { onCreated: (org: Org) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSlug = slug ?? slugify(name);
  const slugError =
    effectiveSlug && !SLUG_RE.test(effectiveSlug)
      ? "En az 2 karakter; küçük harf, rakam ve '-' kullanılabilir, harf ya da rakamla başlamalı."
      : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !effectiveSlug || slugError) return;
    setBusy(true);
    setError(null);
    try {
      await onCreated(await teamApi.createOrg({ name: name.trim(), slug: effectiveSlug }));
    } catch (err) {
      const taken = err instanceof ApiError && err.status === 409;
      setError(taken ? "Bu kısa ad kullanılıyor. Başka bir kısa ad deneyin." : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="card card-pad form" onSubmit={submit}>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="form-grid">
        <Field label="Organizasyon adı">
          {(p) => (
            <input
              {...p}
              className="input"
              required
              autoFocus
              maxLength={120}
              placeholder="Örn. Acme Yazılım"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Kısa ad" hint="Benzersiz olmalı." error={slugError}>
          {(p) => (
            <input
              {...p}
              className="input mono"
              required
              maxLength={64}
              placeholder="acme-yazilim"
              value={effectiveSlug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
            />
          )}
        </Field>
      </div>
      <div className="form-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || !effectiveSlug || !!slugError}>
          Organizasyon oluştur
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Vazgeç
        </Button>
      </div>
    </form>
  );
}

/* ---------- Organizasyon ---------- */

function OrgView({ org, orgs, onSelect }: { org: Org; orgs: Org[]; onSelect: (id: string) => void }) {
  const { refresh } = useAuth();
  const toast = useToast();
  const members = useAsync<OrgMember[]>(() => teamApi.members(org.id), [org.id]);
  const [renaming, setRenaming] = useState(false);
  /** Organizasyondan biri çıkınca açık ekip listeleri de yenilensin. */
  const [version, setVersion] = useState(0);

  const isAdmin = org.role === "owner" || org.role === "admin";

  return (
    <>
      <div className="card card-pad">
        {renaming ? (
          <NameForm
            label="Organizasyon adı"
            initial={org.name}
            submitLabel="Kaydet"
            onCancel={() => setRenaming(false)}
            onSubmit={async (name) => {
              await teamApi.renameOrg(org.id, name);
              await refresh();
              setRenaming(false);
              toast("Organizasyon adı değişti");
            }}
          />
        ) : (
          <div className="team-org">
            {orgs.length > 1 ? (
              <Field label="Organizasyon">
                {(p) => (
                  <select {...p} className="select" value={org.id} onChange={(e) => onSelect(e.target.value)}>
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ) : (
              <h2 style={{ fontSize: "var(--step-1)", overflowWrap: "anywhere" }}>{org.name}</h2>
            )}
            <div className="row">
              {org.role && <span className="muted small">Rolünüz: {ROLE_LABELS[org.role]}</span>}
              {isAdmin && (
                <Button size="sm" onClick={() => setRenaming(true)}>
                  Adı değiştir
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <MembersSection
        org={org}
        isAdmin={isAdmin}
        state={members.state}
        reload={members.reload}
        setData={members.setData}
        onRemoved={() => setVersion((v) => v + 1)}
      />
      <TeamsSection org={org} isAdmin={isAdmin} members={members.state.data ?? []} version={version} />
    </>
  );
}

/* ---------- Üyeler ---------- */

type MembersAsync = ReturnType<typeof useAsync<OrgMember[]>>;

function MembersSection({
  org,
  isAdmin,
  state,
  reload,
  setData,
  onRemoved,
}: {
  org: Org;
  isAdmin: boolean;
  state: MembersAsync["state"];
  reload: MembersAsync["reload"];
  setData: MembersAsync["setData"];
  onRemoved: () => void;
}) {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const [adding, setAdding] = useState(false);
  const invites = useAsync<OrgInvite[]>(
    () => (isAdmin ? teamApi.orgInvites(org.id) : Promise.resolve([])),
    [org.id, isAdmin],
  );
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isOwner = org.role === "owner";
  const list = state.data;
  const ownerCount = list?.filter((m) => m.role === "owner").length ?? 0;
  const isLastOwner = (m: OrgMember) => m.role === "owner" && ownerCount === 1;
  /** Yönetici bir sahibin rolüne dokunamaz; tek sahibin rolü hiç değişmez. */
  const canChange = (m: OrgMember) => isAdmin && (isOwner || m.role !== "owner") && !isLastOwner(m);

  async function applyRole(m: OrgMember, role: OrgRole) {
    await teamApi.setMemberRole(org.id, m.id, role);
    setData((xs) => xs.map((x) => (x.id === m.id ? { ...x, role } : x)));
    if (m.id === me.user.id) await refresh();
    toast(`${m.displayName}: ${ROLE_LABELS[role]}`);
  }

  async function changeRole(m: OrgMember, role: OrgRole) {
    setError(null);
    if (m.id === me.user.id) {
      return ask({
        title: "Kendi rolünüz değiştirilsin mi?",
        body: `Yeni rolünüz “${ROLE_LABELS[role]}” olur. Eski rolünüze dönmek için başka birinin size yetki vermesi gerekir.`,
        confirm: "Rolümü değiştir",
        run: () => applyRole(m, role),
      });
    }
    if (role === "owner") {
      return ask({
        title: `${m.displayName} sahip yapılsın mı?`,
        body: "Sahipler tüm üyeleri ve ekipleri yönetir, sizin rolünüzü değiştirebilir ve sizi organizasyondan çıkarabilir.",
        confirm: "Sahip yap",
        tone: "primary",
        run: () => applyRole(m, role),
      });
    }
    setSavingId(m.id);
    try {
      await applyRole(m, role);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingId(null);
    }
  }

  function askRemove(m: OrgMember) {
    ask({
      title: `${m.displayName} organizasyondan çıkarılsın mı?`,
      body: "Bu organizasyonun kayıtlarına ve projelerine erişimi hemen biter, ekip üyelikleri de silinir. Paylaştığı kayıtlar organizasyonda kalır. Yeniden davet ederseniz ekiplere ayrıca eklemeniz gerekir.",
      confirm: "Çıkar",
      run: async () => {
        await teamApi.removeMember(org.id, m.id);
        setData((xs) => xs.filter((x) => x.id !== m.id));
        onRemoved();
        toast(`${m.displayName} çıkarıldı`);
      },
    });
  }

  function askCancel(i: OrgInvite) {
    ask({
      title: `${i.email} daveti iptal edilsin mi?`,
      body: "Kişi bu daveti artık kabul edemez. İsterseniz sonra yeniden davet edebilirsiniz.",
      confirm: "Daveti iptal et",
      run: async () => {
        try {
          await teamApi.cancelInvite(org.id, i.id);
          toast("Davet iptal edildi");
        } catch (err) {
          // Bu arada yanıtlanmış: listeler güncel durumu göstersin.
          if (!(err instanceof ApiError && err.status === 404)) throw err;
          toast("Bu davet zaten yanıtlanmış ya da iptal edilmiş");
          void reload();
        }
        invites.setData((xs) => xs.filter((x) => x.id !== i.id));
      },
    });
  }

  function askLeave() {
    ask({
      title: `“${org.name}” organizasyonundan ayrılıyor musunuz?`,
      body: "Buradaki kayıtlara ve projelere, kendi kişisel kayıtlarınız dahil, erişiminiz hemen biter. Kayıtlarınız silinmez ama geri dönmek için bir yöneticinin sizi yeniden davet etmesi gerekir.",
      confirm: "Ayrıl",
      run: async () => {
        await teamApi.removeMember(org.id, me.user.id);
        toast(`“${org.name}” organizasyonundan ayrıldınız`);
        await refresh();
      },
    });
  }

  const self = list?.find((m) => m.id === me.user.id);

  return (
    <section className="section" aria-labelledby="org-members">
      <div className="section-head">
        <h2 id="org-members">Üyeler{list ? ` (${list.length})` : ""}</h2>
        {isAdmin && !adding && list && (
          <Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>
            Üye davet et
          </Button>
        )}
      </div>

      {adding && list && (
        <InviteForm
          orgId={org.id}
          isOwner={isOwner}
          members={list}
          onClose={() => setAdding(false)}
          onInvited={() => {
            setAdding(false);
            void invites.reload();
          }}
        />
      )}
      {error && <Alert tone="error">{error}</Alert>}

      <div className="card">
        {state.status === "error" ? (
          <ErrorState message={state.error} onRetry={reload} />
        ) : !list ? (
          <Loading rows={3} />
        ) : (
          <ul className="team-rows">
            {list.map((m) => {
              const isMe = m.id === me.user.id;
              return (
                <li key={m.id}>
                  <Who person={m} isMe={isMe} />
                  <div className="team-acts">
                    {canChange(m) ? (
                      <select
                        className="select"
                        aria-label={`${m.displayName} için rol`}
                        value={m.role}
                        disabled={savingId === m.id}
                        onChange={(e) => void changeRole(m, e.target.value as OrgRole)}
                      >
                        {ORG_ROLES.filter((r) => isOwner || r !== "owner").map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className={`badge ${m.role === "member" ? "" : "badge-admin"}`}>{ROLE_LABELS[m.role]}</span>
                    )}
                    {isMe
                      ? !isLastOwner(m) && (
                          <Button size="sm" variant="danger" onClick={askLeave}>
                            Ayrıl
                          </Button>
                        )
                      : canChange(m) && (
                          <Button
                            size="sm"
                            variant="danger"
                            aria-label={`${m.displayName} kişisini organizasyondan çıkar`}
                            onClick={() => askRemove(m)}
                          >
                            Çıkar
                          </Button>
                        )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {isAdmin && invites.state.status === "error" && (
        <Alert tone="error">Bekleyen davetler yüklenemedi: {invites.state.error}</Alert>
      )}
      {isAdmin && !!invites.state.data?.length && (
        <>
          <h3 style={{ fontSize: "var(--step-0)" }}>Yanıt bekleyen davetler ({invites.state.data.length})</h3>
          <div className="card">
            <ul className="team-rows">
              {invites.state.data.map((i) => (
                <li key={i.id}>
                  <div className="team-who">
                    <strong>{i.email}</strong>
                    <div className="small muted">
                      {ROLE_LABELS[i.role]} olarak · {i.invitedBy} davet etti · {formatRelative(i.createdAt)}
                    </div>
                  </div>
                  <div className="team-acts">
                    <Button size="sm" aria-label={`${i.email} davetini iptal et`} onClick={() => askCancel(i)}>
                      Daveti iptal et
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      {self && list && list.length > 1 && isLastOwner(self) && (
        <p className="small muted">Tek sahip sizsiniz. Ayrılmak ya da rolünüzü değiştirmek için önce başka birini sahip yapın.</p>
      )}
      {dialog}
    </section>
  );
}

function InviteForm({
  orgId,
  isOwner,
  members,
  onInvited,
  onClose,
}: {
  orgId: string;
  isOwner: boolean;
  members: OrgMember[];
  onInvited: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!value) return;
    if (members.some((m) => m.email.toLowerCase() === value.toLowerCase())) {
      setError("Bu kişi zaten üye. Rolünü listeden değiştirebilirsiniz.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await teamApi.inviteMember(orgId, value, role);
      toast("Davet gönderildi");
      onInvited();
    } catch (err) {
      const refused = err instanceof ApiError && err.status === 404;
      setError(
        refused
          ? "Kullanıcı davet edilemedi. E-postayı ve kişinin etkin bir MINDCORE hesabı olduğunu kontrol edin."
          : errorMessage(err),
      );
      setBusy(false);
    }
  }

  return (
    <form className="card card-pad form" onSubmit={submit}>
      <div className="form-grid">
        <Field
          label="E-posta"
          hint="Kişinin etkin bir MINDCORE hesabı olmalı. Daveti panelinde görür ve kabul edince üye olur; e-posta gönderilmez."
          error={error}
        >
          {(p) => (
            <input
              {...p}
              className="input"
              type="email"
              required
              autoFocus
              autoComplete="off"
              maxLength={254}
              placeholder="ad@ornek.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Field>
        <Field label="Rol" hint="Yöneticiler üyeleri ve ekipleri yönetebilir.">
          {(p) => (
            <select {...p} className="select" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {ORG_ROLES.filter((r) => isOwner || r !== "owner").map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="form-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={!email.trim()}>
          Davet et
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Vazgeç
        </Button>
      </div>
    </form>
  );
}

/* ---------- Ekipler ---------- */

const byName = (a: TeamInfo, b: TeamInfo) => a.name.localeCompare(b.name, "tr");

function TeamsSection({
  org,
  isAdmin,
  members,
  version,
}: {
  org: Org;
  isAdmin: boolean;
  members: OrgMember[];
  version: number;
}) {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const { state, reload, setData } = useAsync<TeamInfo[]>(() => teamApi.teams(org.id), [org.id]);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = state.data;

  function askDelete(team: TeamInfo) {
    ask({
      title: `“${team.name}” ekibi silinsin mi?`,
      body: (
        <div className="stack">
          <p>
            Ekiple paylaşılmış kayıtlar silinmez. Her kayıt, onu kaydeden kişinin kişisel kaydına dönüşür ve artık yalnızca
            o kişi görür.
          </p>
          <p>Organizasyondan ayrılmış kişilerin kayıtlarını ise kimse göremez. Bu işlem geri alınamaz.</p>
        </div>
      ),
      confirm: "Ekibi sil",
      run: async () => {
        await teamApi.deleteTeam(team.id);
        setData((xs) => xs.filter((x) => x.id !== team.id));
        toast(`“${team.name}” silindi`);
        if (me.teams.some((t) => t.id === team.id)) await refresh();
      },
    });
  }

  return (
    <section className="section" aria-labelledby="org-teams">
      <div className="section-head">
        <h2 id="org-teams">Ekipler{list ? ` (${list.length})` : ""}</h2>
        {isAdmin && !creating && list && (
          <Button size="sm" variant="primary" icon="plus" onClick={() => setCreating(true)}>
            Yeni ekip
          </Button>
        )}
      </div>

      {creating && (
        <div className="card card-pad">
          <NameForm
            label="Ekip adı"
            submitLabel="Ekip oluştur"
            placeholder="Örn. Mobil"
            onCancel={() => setCreating(false)}
            onSubmit={async (name) => {
              let team: TeamInfo;
              try {
                team = await teamApi.createTeam(org.id, name);
              } catch (err) {
                throw err instanceof ApiError && err.status === 409 ? new Error("Bu adda bir ekip zaten var") : err;
              }
              setData((xs) => [...xs, team].sort(byName));
              setOpenId(team.id);
              setCreating(false);
              toast(`“${team.name}” oluşturuldu`);
              // Oluşturan, ekibin sorumlusu olur.
              await refresh();
            }}
          />
        </div>
      )}

      {state.status === "error" ? (
        <div className="card">
          <ErrorState message={state.error} onRetry={reload} />
        </div>
      ) : !list ? (
        <div className="card">
          <Loading rows={2} />
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <Empty title="Henüz ekip yok">
            {isAdmin
              ? "Ekip kurarak bazı kayıtları organizasyonun tamamı yerine yalnızca ilgili kişilerle paylaşabilirsiniz."
              : "Organizasyon yöneticileri ekip oluşturduğunda burada görünür."}
          </Empty>
        </div>
      ) : (
        list.map((team) => (
          <TeamCard
            key={team.id}
            team={team}
            isAdmin={isAdmin}
            orgMembers={members}
            version={version}
            open={openId === team.id}
            onToggle={() => setOpenId((x) => (x === team.id ? null : team.id))}
            onRenamed={(name) => setData((xs) => xs.map((x) => (x.id === team.id ? { ...x, name } : x)).sort(byName))}
            onDelete={() => askDelete(team)}
          />
        ))
      )}
      {dialog}
    </section>
  );
}

function TeamCard({
  team,
  isAdmin,
  orgMembers,
  version,
  open,
  onToggle,
  onRenamed,
  onDelete,
}: {
  team: TeamInfo;
  isAdmin: boolean;
  orgMembers: OrgMember[];
  version: number;
  open: boolean;
  onToggle: () => void;
  onRenamed: (name: string) => void;
  onDelete: () => void;
}) {
  const me = useMe();
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const myRole = me.teams.find((t) => t.id === team.id)?.role;
  const canManage = isAdmin || myRole === "maintainer";

  return (
    <div className="card">
      <div className="team-card-head">
        {renaming ? (
          <div className="grow">
            <NameForm
              label="Ekip adı"
              initial={team.name}
              submitLabel="Kaydet"
              onCancel={() => setRenaming(false)}
              onSubmit={async (name) => {
                const saved = await teamApi.renameTeam(team.id, name);
                onRenamed(saved.name);
                setRenaming(false);
                toast("Ekip adı değişti");
              }}
            />
          </div>
        ) : (
          <>
            <div className="team-who row">
              <h3>{team.name}</h3>
              {myRole && <span className="badge">{TEAM_ROLE_LABELS[myRole]}</span>}
            </div>
            <div className="team-acts">
              <Button size="sm" aria-expanded={open} aria-label={`${team.name} üyeleri`} onClick={onToggle}>
                {open ? "Üyeleri gizle" : "Üyeler"}
              </Button>
              {canManage && (
                <Button size="sm" aria-label={`${team.name} ekibinin adını değiştir`} onClick={() => setRenaming(true)}>
                  Adı değiştir
                </Button>
              )}
              {isAdmin && (
                <Button size="sm" variant="danger" aria-label={`${team.name} ekibini sil`} onClick={onDelete}>
                  Sil
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      {open && <TeamMembers team={team} canManage={canManage} orgMembers={orgMembers} version={version} />}
    </div>
  );
}

function TeamMembers({
  team,
  canManage,
  orgMembers,
  version,
}: {
  team: TeamInfo;
  canManage: boolean;
  orgMembers: OrgMember[];
  version: number;
}) {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const { state, reload, setData } = useAsync<TeamMember[]>(() => teamApi.teamMembers(team.id), [team.id, version]);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<TeamRole>("member");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const list = state.data;
  const candidates = list ? orgMembers.filter((m) => !list.some((x) => x.id === m.id)) : [];

  async function applyRole(id: string, next: TeamRole, done: string) {
    await teamApi.setTeamMember(team.id, id, next);
    if (id === me.user.id) await refresh();
    toast(done);
    await reload();
  }

  async function save(id: string, next: TeamRole, done: string): Promise<boolean> {
    setBusyId(id);
    setError(null);
    try {
      await applyRole(id, next, done);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusyId(null);
    }
  }

  function changeRole(m: TeamMember, next: TeamRole) {
    const done = `${m.displayName}: ${TEAM_ROLE_LABELS[next]}`;
    if (m.id !== me.user.id || next === "maintainer") return void save(m.id, next, done);
    ask({
      title: "Ekip sorumluluğunu bırakıyor musunuz?",
      body: "Ekip üyesi olarak kalırsınız. Sorumluluğu yeniden almak için başka bir sorumlunun ya da organizasyon yöneticisinin rol vermesi gerekebilir.",
      confirm: "Sorumluluğu bırak",
      run: () => applyRole(m.id, next, done),
    });
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const person = candidates.find((m) => m.id === userId);
    if (!person) return;
    if (await save(person.id, role, `${person.displayName} ekibe eklendi`)) {
      setUserId("");
      setRole("member");
    }
  }

  function askRemove(m: TeamMember) {
    const isMe = m.id === me.user.id;
    ask({
      title: isMe ? `“${team.name}” ekibinden ayrılıyor musunuz?` : `${m.displayName} ekipten çıkarılsın mı?`,
      body: isMe
        ? "Bu ekiple paylaşılan kayıtları, sizin paylaştıklarınız dahil, artık göremezsiniz. Organizasyon üyeliğiniz sürer."
        : "Bu ekiple paylaşılan kayıtları artık göremez. Organizasyon üyeliği sürer.",
      confirm: isMe ? "Ayrıl" : "Çıkar",
      run: async () => {
        await teamApi.removeTeamMember(team.id, m.id);
        setData((xs) => xs.filter((x) => x.id !== m.id));
        toast(isMe ? `“${team.name}” ekibinden ayrıldınız` : `${m.displayName} ekipten çıkarıldı`);
        if (isMe) await refresh();
      },
    });
  }

  return (
    <div className="team-card-body">
      {error && (
        <div style={{ padding: "14px 16px 0" }}>
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {state.status === "error" ? (
        <ErrorState message={state.error} onRetry={reload} />
      ) : !list ? (
        <Loading rows={2} />
      ) : list.length === 0 ? (
        <Empty title="Bu ekipte kimse yok" />
      ) : (
        <ul className="team-rows" aria-label={`${team.name} üyeleri`}>
          {list.map((m) => {
            const isMe = m.id === me.user.id;
            return (
              <li key={m.id}>
                <Who person={m} isMe={isMe} />
                <div className="team-acts">
                  {canManage ? (
                    <select
                      className="select"
                      aria-label={`${m.displayName} için ekip rolü`}
                      value={m.role}
                      disabled={busyId === m.id}
                      onChange={(e) => changeRole(m, e.target.value as TeamRole)}
                    >
                      {TEAM_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {TEAM_ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="badge">{TEAM_ROLE_LABELS[m.role]}</span>
                  )}
                  {(isMe || canManage) && (
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={isMe ? `${team.name} ekibinden ayrıl` : `${m.displayName} kişisini ekipten çıkar`}
                      onClick={() => askRemove(m)}
                    >
                      {isMe ? "Ayrıl" : "Çıkar"}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {canManage && list && candidates.length > 0 && (
        <form className="team-inline" onSubmit={add}>
          <Field label="Ekibe ekle">
            {(p) => (
              <select {...p} className="select" required value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Organizasyondan kişi seçin</option>
                {candidates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.email})
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="field team-narrow">
            <label htmlFor={`role-${team.id}`}>Rol</label>
            <select
              id={`role-${team.id}`}
              className="select"
              value={role}
              onChange={(e) => setRole(e.target.value as TeamRole)}
            >
              {TEAM_ROLES.map((r) => (
                <option key={r} value={r}>
                  {TEAM_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="primary" loading={!!userId && busyId === userId} disabled={!userId}>
            Ekle
          </Button>
        </form>
      )}
      {dialog}
    </div>
  );
}
