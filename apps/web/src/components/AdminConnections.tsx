import { useEffect, useId, useState } from "react";
import { api, errorMessage, type AdminApiKey, type AdminConnection, type AdminUser } from "../lib/api.tsx";
import { formatDateTime, formatNumber, formatRelative } from "../lib/format.tsx";
import { useAsync } from "../lib/hooks.tsx";
import { Alert, Button, ConfirmDialog, Empty, ErrorState, Loading, useToast } from "./ui.tsx";
import "../admin-connections.css";

/**
 * Yönetim paneli "Bağlantılar": kim hangi uygulamayı (MCP OAuth) bağlamış, son ne zaman kullanmış;
 * bağlantıyı kesme ve kalan eski API anahtarları. Bağlantı değeri (belirteç) hiçbir zaman gelmez.
 */
export function AdminConnections({
  users,
  userId,
  onUserIdChange,
  onChanged,
}: {
  users: AdminUser[];
  userId: string;
  onUserIdChange: (id: string) => void;
  /** Bağlantı kesilince (sayıları yenilemek için). */
  onChanged: () => void;
}) {
  const toast = useToast();
  const userSelectId = useId();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [clientQuery, setClientQuery] = useState("");
  // Yazarken her tuşta istek atılmasın.
  useEffect(() => {
    const t = setTimeout(() => setClientQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const page = useAsync(
    () => api.adminConnections({ userId: userId || undefined, clientQuery: clientQuery || undefined }),
    [userId, clientQuery],
  );
  const [more, setMore] = useState<{ items: AdminConnection[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  useEffect(() => {
    setMore(null);
    setMoreError(null);
  }, [page.state]);

  const [target, setTarget] = useState<AdminConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const first = page.state.data;
  const connections = [...(first?.connections ?? []), ...(more?.items ?? [])];
  const cursor = more ? more.cursor : (first?.nextCursor ?? null);
  const filtered = !!userId || !!clientQuery;

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const r = await api.adminConnections({ userId: userId || undefined, clientQuery: clientQuery || undefined, cursor });
      setMore((m) => ({ items: [...(m?.items ?? []), ...r.connections], cursor: r.nextCursor }));
    } catch (err) {
      setMoreError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  async function revoke() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await api.adminRevokeConnection(target.grantId);
      toast(`${who(target.user)} için ${target.client.name} bağlantısı kesildi`);
      setTarget(null);
      void page.reload();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" aria-labelledby="connections">
      <div className="section-head">
        <h2 id="connections">Bağlantılar</h2>
        {first && (
          <span className="muted small" aria-live="polite">
            {formatNumber(connections.length)}
            {cursor ? "+" : ""} bağlantı{filtered ? " (filtreli)" : ""}
          </span>
        )}
      </div>
      <p className="small muted">
        Kimin hangi uygulamayı MINDCORE'a bağladığı. Tanımadığınız bir uygulama ya da yönlendirme adresi görürseniz
        bağlantıyı kesin; uygulama yeniden bağlanmak için kullanıcının onayını ister.
      </p>

      <div className="conn-filters" role="search" aria-label="Bağlantıları filtrele">
        <div className="conn-filter">
          <label htmlFor={userSelectId} className="small muted">
            Kullanıcı
          </label>
          <select
            id={userSelectId}
            className="select"
            value={userId}
            onChange={(e) => onUserIdChange(e.target.value)}
          >
            <option value="">Tüm kullanıcılar</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName ? `${u.displayName} (${u.email})` : u.email}
              </option>
            ))}
          </select>
        </div>
        <div className="conn-filter conn-filter-grow">
          <label htmlFor={searchId} className="small muted">
            Uygulama adı
          </label>
          <input
            id={searchId}
            className="input"
            type="search"
            placeholder="Örn. Cursor, Claude"
            autoComplete="off"
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {filtered && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setQuery("");
              setClientQuery("");
              onUserIdChange("");
            }}
          >
            Filtreyi temizle
          </Button>
        )}
      </div>

      {page.state.status === "error" ? (
        <ErrorState message={page.state.error} onRetry={page.reload} />
      ) : !first ? (
        <div className="card">
          <Loading rows={3} />
        </div>
      ) : connections.length === 0 ? (
        <div className="card">
          <Empty title={filtered ? "Bu filtreye uyan bağlantı yok" : "Henüz bağlı uygulama yok"}>
            {filtered
              ? "Filtreyi değiştirin ya da temizleyin."
              : "Kullanıcılar Araç bağla sayfasından Claude, Cursor, Codex gibi araçları bağladığında burada görünür."}
          </Empty>
        </div>
      ) : (
        <div className="table-wrap" aria-busy={page.state.status === "loading"}>
          <table className="table">
            <caption className="sr-only">Kullanıcıların bağlı uygulamaları</caption>
            <thead>
              <tr>
                <th scope="col">Kullanıcı</th>
                <th scope="col">Uygulama</th>
                <th scope="col">Bağlandı</th>
                <th scope="col">Son kullanım</th>
                <th scope="col" className="actions">
                  <span className="sr-only">İşlemler</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {connections.map((c) => (
                <tr key={c.grantId}>
                  <td>
                    <UserCell user={c.user} />
                  </td>
                  <td data-label="Uygulama">
                    <div className="conn-app">
                      <span className="conn-app-name">{c.client.name}</span>
                      {c.client.verified ? (
                        <span
                          className="badge badge-active"
                          title={`Üst veri belgesi doğrulandı: ${c.client.clientId}`}
                        >
                          Doğrulanmış
                        </span>
                      ) : (
                        <span
                          className="conn-host small muted"
                          title={
                            c.client.redirectHosts && c.client.redirectHosts.length > 1
                              ? `Yönlendirme adresleri: ${c.client.redirectHosts.join(", ")}`
                              : "Yönlendirme adresi (uygulamanın kendini tanıttığı ad doğrulanmadı)"
                          }
                        >
                          <span className="sr-only">Doğrulanmamış; yönlendirme adresi </span>
                          {c.client.redirectHost ?? "bilinmiyor"}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="muted" data-label="Bağlandı" title={formatDateTime(c.createdAt)}>
                    {formatRelative(c.createdAt)}
                  </td>
                  <td
                    className="muted"
                    data-label="Son kullanım"
                    title={c.lastUsedAt ? formatDateTime(c.lastUsedAt) : undefined}
                  >
                    {c.lastUsedAt ? formatRelative(c.lastUsedAt) : "Hiç"}
                  </td>
                  <td className="actions">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setError(null);
                        setTarget(c);
                      }}
                      aria-label={`${who(c.user)} kullanıcısının ${c.client.name} bağlantısını kes`}
                    >
                      Bağlantıyı kes
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {moreError && <Alert tone="error">{moreError}</Alert>}
      {cursor && (
        <div>
          <Button size="sm" onClick={loadMore} loading={loadingMore}>
            Daha fazla yükle
          </Button>
        </div>
      )}

      {first && <LegacyKeys keys={first.apiKeys} />}

      <ConfirmDialog
        open={!!target}
        title={target ? `${who(target.user)} için ${target.client.name} bağlantısı kesilsin mi?` : ""}
        confirmLabel="Bağlantıyı kes"
        tone="danger"
        busy={busy}
        error={error}
        onConfirm={revoke}
        onClose={() => {
          setTarget(null);
          setError(null);
        }}
      >
        Uygulamanın erişimi hemen kapanır; kayıtlar silinmez. Kullanıcı isterse uygulamayı yeniden bağlayıp onaylayabilir.
      </ConfirmDialog>
    </section>
  );
}

function LegacyKeys({ keys }: { keys: AdminApiKey[] }) {
  if (keys.length === 0) return null;
  return (
    <div className="stack conn-legacy">
      <h3 className="conn-subhead">
        Eski API anahtarları <span className="badge badge-muted">{formatNumber(keys.length)}</span>
      </h3>
      <p className="small muted">
        Araçlar artık tek tıkla (OAuth) bağlanıyor. Bu anahtarlar hâlâ geçerli; gerekmiyorsa sahibi kendi panelinden
        iptal edebilir. Askıya alınan hesabın anahtarları da çalışmaz.
      </p>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Etkin eski API anahtarları</caption>
          <thead>
            <tr>
              <th scope="col">Kullanıcı</th>
              <th scope="col">Anahtar</th>
              <th scope="col">Oluşturuldu</th>
              <th scope="col">Son kullanım</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td>
                  <UserCell user={k.user} />
                </td>
                <td data-label="Anahtar">
                  <span>
                    {k.name} <code className="small">{k.keyPrefix}…</code>
                  </span>
                </td>
                <td className="muted" data-label="Oluşturuldu" title={formatDateTime(k.createdAt)}>
                  {formatRelative(k.createdAt)}
                </td>
                <td
                  className="muted"
                  data-label="Son kullanım"
                  title={k.lastUsedAt ? formatDateTime(k.lastUsedAt) : undefined}
                >
                  {k.lastUsedAt ? formatRelative(k.lastUsedAt) : "Hiç"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UserCell({ user }: { user: { email: string; displayName: string } }) {
  return (
    <>
      <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{user.displayName || user.email}</div>
      {user.displayName && (
        <div className="small muted" style={{ overflowWrap: "anywhere" }}>
          {user.email}
        </div>
      )}
    </>
  );
}

const who = (u: { email: string; displayName: string }) => u.displayName || u.email;
