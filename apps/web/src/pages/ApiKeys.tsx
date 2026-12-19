import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorMessage, type ApiKey, type CreatedApiKey } from "../lib/api.tsx";
import { formatDate, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, ConfirmDialog, Empty, ErrorState, Field, Loading, SecretValue, useToast } from "../components/ui.tsx";

/** Anahtar oluşturma formu; kurulum rehberinde de kullanılır. */
export function CreateKeyForm({
  onCreated,
  defaultName = "",
  submitLabel = "Anahtar oluştur",
}: {
  onCreated: (k: CreatedApiKey) => void;
  defaultName?: string;
  submitLabel?: string;
}) {
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.createApiKey(name.trim()));
      setName("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div className="grow" style={{ minWidth: 220 }}>
          <Field label="Anahtar adı" hint="Nerede kullandığınızı hatırlatacak bir ad, örn. “İş dizüstü – Claude Code”.">
            {(p) => (
              <input
                {...p}
                className="input"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
        </div>
      </div>
      <div className="form-actions">
        <Button type="submit" variant="primary" icon="key" loading={busy} disabled={!name.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function NewKeyNotice({ created }: { created: CreatedApiKey }) {
  return (
    <div className="stack">
      <Alert tone="warn">
        <strong>Bu anahtarı şimdi kopyalayın.</strong> Güvenliğiniz için yalnızca bir kez gösterilir; sayfadan ayrıldığınızda
        bir daha göremezsiniz. Kaybederseniz iptal edip yenisini oluşturun.
      </Alert>
      <SecretValue value={created.key} label={`${created.name} API anahtarı`} />
    </div>
  );
}

export function ApiKeys() {
  useTitle("API anahtarları");
  const toast = useToast();
  const keys = useAsync<ApiKey[]>(() => api.apiKeys(), []);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setError(null);
    try {
      await api.revokeApiKey(revoking.id);
      keys.setData((xs) => xs.map((k) => (k.id === revoking.id ? { ...k, revokedAt: new Date().toISOString() } : k)));
      if (created?.id === revoking.id) setCreated(null);
      toast("Anahtar iptal edildi");
      setRevoking(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const s = keys.state;
  const active = s.status === "ready" ? s.data.filter((k) => !k.revokedAt) : [];
  const revoked = s.status === "ready" ? s.data.filter((k) => k.revokedAt) : [];

  return (
    <div className="page">
      <PageHead
        title="API anahtarları"
        lede={
          <>
            Claude Code, Cursor ve diğer araçlar MINDCORE'a bu anahtarlarla bağlanır. Her cihaz ya da araç için ayrı anahtar
            kullanmanız, birini iptal ettiğinizde diğerlerinin çalışmaya devam etmesini sağlar.{" "}
            <Link to="/welcome">Kurulum rehberi</Link>
          </>
        }
      />

      <section className="card card-pad stack" aria-labelledby="new-key">
        <h2 id="new-key" style={{ fontSize: "var(--step-1)" }}>
          Yeni anahtar
        </h2>
        {created ? (
          <>
            <NewKeyNotice created={created} />
            <div className="row">
              <Button onClick={() => setCreated(null)}>Kopyaladım, kapat</Button>
            </div>
          </>
        ) : (
          <CreateKeyForm
            onCreated={(k) => {
              setCreated(k);
              void keys.reload();
            }}
          />
        )}
      </section>

      <section className="section" aria-labelledby="key-list">
        <div className="section-head">
          <h2 id="key-list">Etkin anahtarlar</h2>
        </div>
        {s.status === "error" ? (
          <ErrorState message={s.error} onRetry={keys.reload} />
        ) : s.status === "loading" ? (
          <div className="card">
            <Loading rows={3} />
          </div>
        ) : active.length === 0 ? (
          <div className="card">
            <Empty title="Etkin anahtarınız yok">Yukarıdan bir anahtar oluşturup aracınıza ekleyin.</Empty>
          </div>
        ) : (
          <KeyTable keys={active} onRevoke={setRevoking} />
        )}
      </section>

      {revoked.length > 0 && (
        <section className="section" aria-labelledby="revoked-list">
          <div className="section-head">
            <h2 id="revoked-list">İptal edilenler</h2>
          </div>
          <KeyTable keys={revoked} />
        </section>
      )}

      <ConfirmDialog
        open={!!revoking}
        title={`“${revoking?.name ?? ""}” iptal edilsin mi?`}
        confirmLabel="Anahtarı iptal et"
        busy={busy}
        error={error}
        onConfirm={revoke}
        onClose={() => {
          setRevoking(null);
          setError(null);
        }}
      >
        Bu anahtarı kullanan araçlar hemen erişimini kaybeder. İşlem geri alınamaz.
      </ConfirmDialog>
    </div>
  );
}

function KeyTable({ keys, onRevoke }: { keys: ApiKey[]; onRevoke?: (k: ApiKey) => void }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Ad</th>
            <th scope="col">Önek</th>
            <th scope="col">Oluşturulma</th>
            <th scope="col">{onRevoke ? "Son kullanım" : "İptal"}</th>
            {onRevoke && (
              <th scope="col" className="actions">
                <span className="sr-only">İşlemler</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k.id} style={k.revokedAt ? { color: "var(--muted)" } : undefined}>
              <td style={{ fontWeight: 600 }}>{k.name}</td>
              <td>
                <code>{k.keyPrefix}…</code>
              </td>
              <td>{formatDate(k.createdAt)}</td>
              <td>{onRevoke ? (k.lastUsedAt ? formatRelative(k.lastUsedAt) : "Hiç kullanılmadı") : formatDate(k.revokedAt!)}</td>
              {onRevoke && (
                <td className="actions">
                  <Button size="sm" variant="danger" onClick={() => onRevoke(k)}>
                    İptal et
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
