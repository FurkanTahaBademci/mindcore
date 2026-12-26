import { useState, type FormEvent } from "react";
import { errorMessage, type Memory, type Scope } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, formatNumber, formatRelative, SCOPE_LABELS } from "../lib/format.tsx";
import { useAsync } from "../lib/hooks.tsx";
import { COMMENT_MAX_LENGTH, sharingApi, type MemoryComment, type Sharing, type TeamName } from "../lib/sharing-api.tsx";
import { Alert, Button, ConfirmDialog, ErrorState, Field, Icon, Loading, useToast } from "./ui.tsx";

/** Paylaşılan kayıtların kapsam rozeti (liste ve ayrıntı). */
export function ScopeBadge({ scope, label }: { scope: Scope; label?: string }) {
  return (
    <span className={`badge scope-badge scope-${scope}`}>
      <Icon name={scope === "personal" ? "user" : "users"} size={13} />
      <span>{label ?? SCOPE_LABELS[scope] ?? scope}</span>
    </span>
  );
}

/** Seçim kutusu değeri: "personal", "org" ya da "team:<id>". */
const toValue = (s: { scope: Scope; teamId?: string | null }) => (s.scope === "team" ? `team:${s.teamId}` : s.scope);
const toSharing = (v: string): Sharing =>
  v.startsWith("team:") ? { scope: "team", teamId: v.slice(5) } : { scope: v as Scope };

function audience(s: Sharing, teamName: string | undefined, orgName: string | undefined, isOwner: boolean) {
  if (s.scope === "personal") return isOwner ? "Bu kaydı ve yorumlarını yalnızca siz görürsünüz." : "Bu kayıt kişisel.";
  const name = s.scope === "team" ? teamName : orgName;
  const who = `${s.scope === "team" ? "Ekibin" : "Organizasyonun"} tüm üyeleri${name ? ` (${name})` : ""}`;
  return `${who} bu kaydı ve yorumlarını görür. Kayıt, onların yapay zekâ araçlarına verilen bağlama da girebilir.`;
}

/** Kaydı kimlerin gördüğü; sahibi buradan değiştirir. */
export function SharingCard({ memory, onChange }: { memory: Memory; onChange: (m: Memory) => void }) {
  const me = useMe();
  const toast = useToast();
  const isOwner = memory.ownerUserId === me.user.id;
  const orgName = me.orgs.find((o) => o.id === memory.orgId)?.name;
  const myTeamIds = new Set(me.teams.filter((t) => t.orgId === memory.orgId).map((t) => t.id));
  const needTeams = memory.scope === "team" || (isOwner && myTeamIds.size > 0);

  const teams = useAsync<TeamName[]>(
    () => (needTeams ? sharingApi.orgTeams(memory.orgId) : Promise.resolve([])),
    [memory.orgId, needTeams],
  );
  const allTeams = teams.state.data ?? [];
  const teamName = (id?: string | null) => allTeams.find((t) => t.id === id)?.name;

  const current = toValue(memory);
  const [value, setValue] = useState(current);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = toSharing(value);
  const changed = value !== current;
  // Yeni birileri görmeye başlayacaksa onay istenir. Organizasyondan ekibe geçmek daraltmadır.
  const widens = changed && next.scope !== "personal" && memory.scope !== "org";
  const nextAudience = audience(next, teamName(next.teamId), orgName, isOwner);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onChange(await sharingApi.share(memory.id, next));
      setConfirm(false);
      toast(next.scope === "personal" ? "Kayıt artık yalnızca size açık" : "Paylaşım güncellendi");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const options = allTeams.filter((t) => myTeamIds.has(t.id));
  const missingCurrent = memory.scope === "team" && !options.some((t) => t.id === memory.teamId);

  return (
    <section className="card card-pad stack" aria-label="Paylaşım">
      <div className="sharing-head">
        <h2>Paylaşım</h2>
        <ScopeBadge scope={memory.scope} label={memory.scope === "team" ? teamName(memory.teamId) : undefined} />
      </div>
      {!isOwner ? (
        <p className="muted small">{audience(toSharing(current), teamName(memory.teamId), orgName, false)}</p>
      ) : (
        <>
          <Field label="Kimler görebilir?" hint={changed ? `Kaydettiğinizde: ${nextAudience}` : nextAudience}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={value}
                disabled={busy}
                onChange={(e) => {
                  setValue(e.target.value);
                  setError(null);
                }}
              >
                <option value="personal">Yalnızca ben</option>
                {missingCurrent && <option value={current}>{`Ekip: ${teamName(memory.teamId) ?? "şu anki"}`}</option>}
                {options.map((t) => (
                  <option key={t.id} value={`team:${t.id}`}>
                    Ekip: {t.name}
                  </option>
                ))}
                <option value="org">{orgName ? `Tüm organizasyon (${orgName})` : "Tüm organizasyon"}</option>
              </select>
            )}
          </Field>
          {teams.state.status === "error" && (
            <div className="row">
              <span className="field-error" role="alert">
                Ekipler yüklenemedi: {teams.state.error}
              </span>
              <Button size="sm" onClick={() => void teams.reload()}>
                Tekrar dene
              </Button>
            </div>
          )}
          {error && !confirm && <Alert tone="error">{error}</Alert>}
          {changed && (
            <div className="row">
              <Button
                variant="primary"
                loading={busy && !confirm}
                onClick={() => (widens ? setConfirm(true) : void save())}
              >
                Kaydet
              </Button>
              {!busy && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setValue(current);
                    setError(null);
                  }}
                >
                  Vazgeç
                </Button>
              )}
            </div>
          )}
          <ConfirmDialog
            open={confirm}
            title="Bu kayıt paylaşılsın mı?"
            confirmLabel="Paylaş"
            tone="primary"
            busy={busy}
            error={error}
            onConfirm={() => void save()}
            onClose={() => {
              setConfirm(false);
              setError(null);
            }}
          >
            {nextAudience} Daha önce yazılmış yorumlar da onlara açılır. İstediğiniz zaman yeniden kişisel yapabilirsiniz.
          </ConfirmDialog>
        </>
      )}
    </section>
  );
}

/** Kaydın yorumları. Metin her zaman düz yazı olarak basılır (React kaçışlar). */
export function MemoryComments({ memory }: { memory: Memory }) {
  const me = useMe();
  const toast = useToast();
  const isOwner = memory.ownerUserId === me.user.id;
  const comments = useAsync<MemoryComment[]>(() => sharingApi.comments(memory.id), [memory.id]);
  const { state } = comments;

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<MemoryComment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const left = COMMENT_MAX_LENGTH - draft.trim().length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const content = draft.trim();
    if (sending) return;
    if (!content) return setSendError("Önce yorumunuzu yazın.");
    if (left < 0) return setSendError(`Yorum en fazla ${formatNumber(COMMENT_MAX_LENGTH)} karakter olabilir.`);
    setSending(true);
    setSendError(null);
    try {
      const { redactions, ...added } = await sharingApi.addComment(memory.id, content);
      if (state.status === "ready") comments.setData((xs) => [...xs, added]);
      else void comments.reload();
      setDraft("");
      toast(redactions > 0 ? "Yorum eklendi, gizli bilgi maskelendi" : "Yorum eklendi");
    } catch (err) {
      setSendError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function remove() {
    if (!toDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await sharingApi.deleteComment(memory.id, toDelete.id);
      comments.setData((xs) => xs.filter((c) => c.id !== toDelete.id));
      setToDelete(null);
      toast("Yorum silindi");
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="section" aria-labelledby="comments-title">
      <div className="section-head">
        <h2 id="comments-title">Yorumlar</h2>
        {state.data && state.data.length > 0 && <span className="muted small">{formatNumber(state.data.length)} yorum</span>}
      </div>
      <div className="card">
        {state.status === "error" ? (
          <ErrorState message={state.error} onRetry={() => void comments.reload()} />
        ) : !state.data ? (
          <Loading rows={2} label="Yorumlar yükleniyor…" />
        ) : state.data.length === 0 ? (
          <p className="comments-empty muted">Henüz yorum yok.</p>
        ) : (
          <ul className="comments">
            {state.data.map((c) => (
              <li key={c.id}>
                <div className="comment-head">
                  <strong>{c.mine ? "Siz" : c.author.displayName}</strong>
                  <time className="muted small" dateTime={c.createdAt} title={formatDateTime(c.createdAt)}>
                    {formatRelative(c.createdAt)}
                  </time>
                  {(c.mine || isOwner) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      className="comment-delete"
                      aria-label={c.mine ? "Yorumunuzu silin" : `${c.author.displayName} adlı kişinin yorumunu silin`}
                      onClick={() => setToDelete(c)}
                    />
                  )}
                </div>
                <p className="comment-text">{c.content}</p>
              </li>
            ))}
          </ul>
        )}
        <form className="comment-form" onSubmit={(e) => void submit(e)}>
          <Field
            label="Yorum yazın"
            hint={
              left < 500
                ? left < 0
                  ? `${formatNumber(-left)} karakter fazla`
                  : `${formatNumber(left)} karakter kaldı`
                : memory.scope === "personal"
                  ? "Kayıt kişisel olduğu için yorumu yalnızca siz görürsünüz."
                  : "Bu kaydı gören herkes yorumunuzu okur."
            }
            error={sendError}
          >
            {(props) => (
              <textarea
                {...props}
                className="textarea"
                rows={3}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setSendError(null);
                }}
              />
            )}
          </Field>
          <div>
            <Button type="submit" variant="primary" icon="comment" loading={sending}>
              Yorum ekle
            </Button>
          </div>
        </form>
      </div>
      <ConfirmDialog
        open={toDelete !== null}
        title="Bu yorum silinsin mi?"
        confirmLabel="Yorumu sil"
        busy={deleting}
        error={deleteError}
        onConfirm={() => void remove()}
        onClose={() => {
          setToDelete(null);
          setDeleteError(null);
        }}
      >
        Yorum bu kaydı gören herkes için kaldırılır.
      </ConfirmDialog>
    </section>
  );
}
