import { Link, Navigate } from "react-router";
import { api, ApiError, type EmbeddingStatus, type OAuthGrant, type Memory, type Project, type RetrievalStats } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatNumber } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { onboardingDismissed } from "../lib/onboarding.tsx";
import { PageHead } from "../components/Layout.tsx";
import { MemoryList } from "../components/MemoryList.tsx";
import { MyInvites } from "../components/MyInvites.tsx";
import { Empty, ErrorState, Icon, Loading } from "../components/ui.tsx";

function Stat({ value, label, sub }: { value: string; label: string; sub?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

function EmbeddingCard({ status }: { status: EmbeddingStatus }) {
  if (!status.enabled) {
    return (
      <div className="card card-pad stack">
        <h2 style={{ fontSize: "var(--step-1)" }}>Anlamsal arama</h2>
        <p className="muted">
          Bu sunucuda vektör sağlayıcısı kapalı. Arama yalnızca kelime eşleşmesiyle çalışır.
        </p>
      </div>
    );
  }
  const total = status.done + status.pending + status.failed;
  const pct = (n: number) => (total === 0 ? 0 : (n / total) * 100);
  return (
    <div className="card card-pad stack">
      <div className="section-head">
        <h2 style={{ fontSize: "var(--step-1)" }}>Anlamsal arama</h2>
        <span className="badge badge-active">Açık</span>
      </div>
      <p className="muted small">
        Kayıtlarınız arka planda vektöre çevrilir; işlenen kayıtlar anlam aramasında bulunabilir.
      </p>
      {total === 0 ? (
        <p className="small">Henüz işlenecek kaydınız yok.</p>
      ) : (
        <>
          <div className="meter" role="img" aria-label={`${status.done} işlendi, ${status.pending} bekliyor, ${status.failed} başarısız`}>
            <span className="m-done" style={{ width: `${pct(status.done)}%` }} />
            <span className="m-pending" style={{ width: `${pct(status.pending)}%` }} />
            <span className="m-failed" style={{ width: `${pct(status.failed)}%` }} />
          </div>
          <div className="legend">
            <span>
              <i style={{ background: "var(--ok)" }} />
              {formatNumber(status.done)} işlendi
            </span>
            <span>
              <i style={{ background: "var(--accent)", opacity: 0.55 }} />
              {formatNumber(status.pending)} bekliyor
            </span>
            {status.failed > 0 && (
              <span>
                <i style={{ background: "var(--danger)" }} />
                {formatNumber(status.failed)} başarısız
              </span>
            )}
          </div>
        </>
      )}
      <p className="small muted">
        Model: <code>{status.model}</code>
      </p>
    </div>
  );
}

interface Overview {
  /** null: OAuth uçları henüz yayında değil (404). */
  grants: OAuthGrant[] | null;
  projects: Project[];
  embeddings: EmbeddingStatus | null;
  stats: RetrievalStats | null;
}

export function Dashboard() {
  useTitle("Genel bakış");
  const me = useMe();
  const overview = useAsync<Overview>(async () => {
    const [grants, projects, embeddings, stats] = await Promise.all([
      api
        .oauthGrants()
        .then((r) => r.grants)
        .catch((err) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        }),
      api.projects(),
      api.embeddingStatus().catch(() => null),
      api.retrievalStats().catch(() => null),
    ]);
    return { grants, projects, embeddings, stats };
  }, []);
  const recent = useAsync<Memory[]>(() => api.recentMemories({ limit: 8 }), []);

  const o = overview.state.status === "ready" ? overview.state.data : null;
  // İlk giriş: hiç bağlı uygulaması olmayan kullanıcı kurulum rehberine yönlendirilir (bir kez kapatılabilir).
  if (o && o.grants !== null && o.grants.length === 0 && !onboardingDismissed(me.user.id)) {
    return <Navigate to="/welcome" replace />;
  }

  const firstName = (me.user.displayName || me.user.email).split(/\s+/)[0];
  const ownMemories =
    me.stats?.memoryCount ??
    (o?.embeddings?.enabled ? o.embeddings.done + o.embeddings.pending + o.embeddings.failed : null);
  const saved =
    o?.stats && o.stats.baseline_tokens > 0
      ? Math.max(0, Math.round((1 - o.stats.returned_tokens / o.stats.baseline_tokens) * 100))
      : null;

  return (
    <div className="page">
      <PageHead title={`Merhaba, ${firstName}`} lede="Hafızanızın durumu ve son eklenen kayıtlar." />
      <MyInvites />

      {overview.state.status === "error" ? (
        <ErrorState message={overview.state.error} onRetry={overview.reload} />
      ) : !o ? (
        <div className="stats" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div className="stat" key={i}>
              <span className="skeleton" style={{ width: "60%" }} />
              <span className="skeleton" style={{ width: "40%", height: 28 }} />
            </div>
          ))}
        </div>
      ) : (
        <div className="stats">
          <Stat
            label="Kayıtlarınız"
            value={ownMemories === null ? "—" : formatNumber(ownMemories)}
            sub={ownMemories === null ? "Sayı şu an alınamıyor" : "Size ait kayıtlar"}
          />
          <Stat label="Projeler" value={formatNumber(o.projects.length)} sub={`${me.orgs.length} organizasyonda`} />
          <Stat label="Bağlı uygulama" value={o.grants === null ? "—" : formatNumber(o.grants.length)} />
          <Stat
            label="Bağlam istekleri"
            value={o.stats ? formatNumber(o.stats.requests) : "—"}
            sub={saved !== null ? `Projenin tüm hafızasına göre %${saved} daha az token` : o.stats ? `Ort. ${o.stats.avg_latency_ms} ms` : undefined}
          />
        </div>
      )}

      <div className="split">
        <section className="section" aria-labelledby="recent">
          <div className="section-head">
            <h2 id="recent">Son kayıtlar</h2>
            <Link to="/memories" className="small">
              Tümünü gör
            </Link>
          </div>
          {recent.state.status === "loading" && !recent.state.data ? (
            <div className="card">
              <Loading rows={4} />
            </div>
          ) : recent.state.status === "error" ? (
            <ErrorState message={recent.state.error} onRetry={recent.reload} />
          ) : recent.state.data && recent.state.data.length > 0 ? (
            <MemoryList items={recent.state.data} projects={o?.projects ?? []} />
          ) : (
            <div className="card">
              <Empty
                title="Henüz kayıt yok"
                action={
                  <Link className="btn btn-primary" to="/connect">
                    Bir aracı bağla
                  </Link>
                }
              >
                Claude Code'u veya başka bir MCP aracını bağladığınızda konuşmalarınız ve kararlarınız burada görünür.
              </Empty>
            </div>
          )}
        </section>

        <aside className="stack">
          {o?.embeddings ? (
            <EmbeddingCard status={o.embeddings} />
          ) : overview.state.status === "loading" ? (
            <div className="card">
              <Loading rows={3} />
            </div>
          ) : null}
          <div className="card" style={{ padding: 8 }}>
            <nav className="quick" aria-label="Kısayollar">
              <Link to="/memories">
                Hafızada ara <Icon name="search" size={16} />
              </Link>
              <Link to="/connect">
                Bir aracı bağla <Icon name="link" size={16} />
              </Link>
              <Link to="/projects">
                Proje ekle <Icon name="folder" size={16} />
              </Link>
              <Link to="/welcome">
                Kurulum rehberi <Icon name="rocket" size={16} />
              </Link>
            </nav>
          </div>
        </aside>
      </div>
    </div>
  );
}
