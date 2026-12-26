import { useState } from "react";
import { errorMessage } from "../lib/api.tsx";
import { useAuth } from "../lib/auth.tsx";
import { formatRelative, ROLE_LABELS } from "../lib/format.tsx";
import { dropInvite, useMyInvites } from "../lib/invites.tsx";
import { teamApi, type MyOrgInvite } from "../lib/team-api.tsx";
import { Alert, Button, useToast } from "./ui.tsx";

/** Kullanıcıya gelen organizasyon davetleri. Bekleyen yoksa hiçbir şey çizmez. */
export function MyInvites({ onJoined }: { onJoined?: (orgId: string) => void }) {
  const invites = useMyInvites();
  const { refresh } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<{ id: string; accept: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(invite: MyOrgInvite, accept: boolean) {
    setBusy({ id: invite.id, accept });
    setError(null);
    try {
      if (accept) {
        const joined = await teamApi.acceptInvite(invite.id);
        await refresh();
        onJoined?.(joined.orgId);
        toast(`“${invite.orgName}” organizasyonuna katıldınız`);
      } else {
        await teamApi.declineInvite(invite.id);
        toast("Davet reddedildi");
      }
      dropInvite(invite.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (!invites.length && !error) return null;
  return (
    <section className="section" aria-labelledby="my-invites">
      <div className="section-head">
        <h2 id="my-invites">Size gelen davetler</h2>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {invites.length > 0 && (
        <div className="card">
          <ul className="team-rows">
            {invites.map((i) => (
              <li key={i.id}>
                <div className="team-who">
                  <strong>{i.orgName}</strong>
                  <div className="small muted">
                    {i.invitedBy.displayName} ({i.invitedBy.email}) sizi davet etti. Rolünüz: {ROLE_LABELS[i.role]} ·{" "}
                    {formatRelative(i.createdAt)}
                  </div>
                </div>
                <div className="team-acts">
                  <Button
                    size="sm"
                    variant="primary"
                    aria-label={`${i.orgName} davetini kabul et`}
                    loading={busy?.id === i.id && busy.accept}
                    disabled={!!busy}
                    onClick={() => void answer(i, true)}
                  >
                    Kabul et
                  </Button>
                  <Button
                    size="sm"
                    aria-label={`${i.orgName} davetini reddet`}
                    loading={busy?.id === i.id && !busy.accept}
                    disabled={!!busy}
                    onClick={() => void answer(i, false)}
                  >
                    Reddet
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
