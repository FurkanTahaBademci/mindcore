import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, errorMessage, MEMORY_KINDS, type Memory, type MemoryKind, type Project, type SearchMode } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, formatNumber, KIND_LABELS, platformLabel } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { MemoryList } from "../components/MemoryList.tsx";
import { MemoryComments, SharingCard } from "../components/MemorySharing.tsx";
import { Button, ConfirmDialog, CopyButton, Empty, ErrorState, Icon, KindTag, Loading, useToast } from "../components/ui.tsx";

const MODES: { value: SearchMode; label: string; hint: string }[] = [
  { value: "hybrid", label: "Karma", hint: "Kelime ve anlam aramasını birleştirir" },
  { value: "keyword", label: "Kelime", hint: "Yalnızca geçen kelimelere bakar" },
  { value: "semantic", label: "Anlam", hint: "Yalnızca anlam benzerliğine bakar" },
];

const isMode = (v: string | null): v is SearchMode => v === "hybrid" || v === "keyword" || v === "semantic";

export function Memories() {
  useTitle("Hafıza");
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const mode: SearchMode = isMode(params.get("mode")) ? (params.get("mode") as SearchMode) : "hybrid";
  const projectId = params.get("project") ?? "";
  const orgId = params.get("org") ?? "";
  const kinds = (params.get("kinds")?.split(",").filter((k) => (MEMORY_KINDS as readonly string[]).includes(k)) ??
    []) as MemoryKind[];

  const [draft, setDraft] = useState(q);

  const projects = useAsync<Project[]>(() => api.projects(), []);
  const projectList = projects.state.status === "ready" ? projects.state.data : [];
  const visibleProjects = orgId ? projectList.filter((p) => p.orgId === orgId) : projectList;

  const results = useAsync(async () => {
    const scope = { orgId: orgId || undefined, projectId: projectId || undefined };
    if (q.trim()) {
      return {
        kind: "search" as const,
        items: await api.searchMemories({ query: q.trim(), mode, kinds: kinds.length ? kinds : undefined, limit: 30, ...scope }),
        nextCursor: null as string | null,
      };
    }
    // Tür filtresi sunucuya da gönderilir; desteklemeyen sürümler için istemcide de uygulanır.
    const page = await api.memoriesPage({ ...scope, limit: 50, kinds: kinds.length ? kinds.join(",") : undefined });
    return {
      kind: "recent" as const,
      items: kinds.length ? page.items.filter((m) => kinds.includes(m.kind)) : page.items,
      nextCursor: page.nextCursor,
    };
  }, [q, mode, projectId, orgId, kinds.join(",")]);

  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  async function loadMore(cursor: string) {
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api.memoriesPage({
        orgId: orgId || undefined,
        projectId: projectId || undefined,
        limit: 50,
        kinds: kinds.length ? kinds.join(",") : undefined,
        cursor,
      });
      const fresh = kinds.length ? page.items.filter((m) => kinds.includes(m.kind)) : page.items;
      results.setData((d) =>
        d.kind === "recent" ? { ...d, items: [...d.items, ...fresh], nextCursor: page.nextCursor } : d,
      );
    } catch (err) {
      setMoreError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  function update(next: Record<string, string | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    update({ q: draft.trim() || null });
  }

  function toggleKind(k: MemoryKind) {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    update({ kinds: next.length ? next.join(",") : null });
  }

  const state = results.state;
  const data = state.status === "ready" ? state.data : state.data;

  return (
    <div className="page">
      <PageHead
        title="Hafıza"
        lede="Görebildiğiniz tüm kayıtlar: kişisel kayıtlarınız ile ekip ve organizasyon kapsamında paylaşılanlar."
      />

      <section className="stack" aria-label="Arama ve filtreler">
        <form className="filters" role="search" onSubmit={submit}>
          <label htmlFor="q" className="sr-only">
            Hafızada ara
          </label>
          <input
            id="q"
            className="input"
            type="search"
            placeholder="Örn. oturum çerezi neden Strict?"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (!e.target.value && q) update({ q: null });
            }}
          />
          <Button type="submit" variant="primary" icon="search">
            Ara
          </Button>
        </form>

        <div className="filters-row">
          <div className="segmented" role="group" aria-label="Arama yöntemi">
            {MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                title={m.hint}
                aria-pressed={mode === m.value}
                onClick={() => update({ mode: m.value === "hybrid" ? null : m.value })}
              >
                {m.label}
              </button>
            ))}
          </div>
          {me.orgs.length > 1 && (
            <>
              <label htmlFor="org" className="sr-only">
                Organizasyon
              </label>
              <select
                id="org"
                className="select"
                value={orgId}
                onChange={(e) => update({ org: e.target.value || null, project: null })}
              >
                <option value="">Tüm organizasyonlar</option>
                {me.orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor="project" className="sr-only">
            Proje
          </label>
          <select
            id="project"
            className="select"
            value={projectId}
            onChange={(e) => update({ project: e.target.value || null })}
            disabled={projects.state.status === "loading"}
          >
            <option value="">Tüm projeler</option>
            {visibleProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="chips" role="group" aria-label="Kayıt türü">
          {MEMORY_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className={`chip kind-${k}`}
              aria-pressed={kinds.includes(k)}
              onClick={() => toggleKind(k)}
            >
              {KIND_LABELS[k]}
            </button>
          ))}
          {kinds.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => update({ kinds: null })}>
              Türleri temizle
            </Button>
          )}
        </div>
      </section>

      <section className="section" aria-live="polite" aria-busy={state.status === "loading"}>
        <div className="section-head">
          <h2>{q ? `“${q}” için sonuçlar` : "Son kayıtlar"}</h2>
          {data && <span className="muted small">{formatNumber(data.items.length)} kayıt</span>}
        </div>
        {state.status === "error" ? (
          <ErrorState message={state.error} onRetry={results.reload} />
        ) : !data ? (
          <div className="card">
            <Loading rows={5} />
          </div>
        ) : data.items.length === 0 ? (
          <div className="card">
            {q ? (
              <Empty title="Eşleşen kayıt yok">
                Farklı kelimeler deneyin ya da yöntemi “Anlam” olarak değiştirin; anlam araması aynı fikri farklı sözcüklerle
                anlatan kayıtları da bulur.
              </Empty>
            ) : projectId || kinds.length || orgId ? (
              <Empty title="Bu filtrelerle kayıt yok">Filtreleri gevşetip tekrar bakın.</Empty>
            ) : (
              <Empty
                title="Hafızanız boş"
                action={
                  <Link className="btn btn-primary" to="/connect">
                    Bir aracı bağla
                  </Link>
                }
              >
                Bir aracı bağlayıp projede kaydı açtığınızda konuşmalar ve kararlar burada birikir.
              </Empty>
            )}
          </div>
        ) : (
          <div style={{ opacity: state.status === "loading" ? 0.6 : 1 }}>
            <MemoryList items={data.items} projects={projectList} />
            {data.nextCursor && (
              <div className="row" style={{ justifyContent: "center", marginTop: 14 }}>
                <Button loading={loadingMore} onClick={() => void loadMore(data.nextCursor!)}>
                  Daha fazla yükle
                </Button>
              </div>
            )}
            {moreError && <ErrorState message={moreError} />}
          </div>
        )}
      </section>
    </div>
  );
}

export function MemoryDetail() {
  const { id = "" } = useParams();
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const memory = useAsync<Memory>(() => api.memory(id), [id]);
  const projects = useAsync<Project[]>(() => api.projects(), []);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const m = memory.state.status === "ready" ? memory.state.data : null;
  useTitle(m?.title ?? "Kayıt");

  const project =
    m?.projectId && projects.state.status === "ready" ? projects.state.data.find((p) => p.id === m.projectId) : undefined;
  const org = m ? me.orgs.find((o) => o.id === m.orgId) : undefined;
  const isOwner = m?.ownerUserId === me.user.id;

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteMemory(id);
      toast("Kayıt silindi");
      navigate("/memories", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div>
        <Link to="/memories" className="btn btn-ghost btn-sm" style={{ marginLeft: -10 }}>
          <Icon name="back" size={16} />
          Hafıza
        </Link>
      </div>
      {memory.state.status === "error" ? (
        <ErrorState message={memory.state.error} onRetry={memory.reload} />
      ) : !m ? (
        <div className="card">
          <Loading rows={6} />
        </div>
      ) : (
        <>
          <div className="page-head">
            <div style={{ minWidth: 0 }}>
              <KindTag kind={m.kind} />
              <h1 style={{ marginTop: 8, fontSize: "var(--step-3)", overflowWrap: "anywhere" }}>
                {m.title ?? m.filePath ?? "Başlıksız kayıt"}
              </h1>
            </div>
            <div className="row">
              <CopyButton text={m.content} label="İçeriği kopyala" size="md" />
              {isOwner && (
                <Button variant="danger" icon="trash" onClick={() => setConfirm(true)}>
                  Kaydı sil
                </Button>
              )}
            </div>
          </div>
          <div className="detail">
            <article className="card detail-body" aria-label="Kayıt içeriği">
              <pre
                style={
                  m.kind === "code" || m.kind === "file"
                    ? undefined
                    : { fontFamily: "var(--font-sans)", fontSize: "var(--step-0)", lineHeight: 1.65 }
                }
              >
                {m.content}
              </pre>
            </article>
            <aside className="stack">
              <SharingCard
                key={m.id}
                memory={m}
                onChange={(updated) => memory.setData((prev) => ({ ...prev, ...updated }))}
              />
              <div className="card">
                <dl className="facts">
                  <div>
                    <dt>Zaman</dt>
                    <dd>{formatDateTime(m.occurredAt)}</dd>
                  </div>
                  <div>
                    <dt>Kaynak</dt>
                    <dd>{platformLabel(m.sourcePlatform)}</dd>
                  </div>
                  {org && (
                    <div>
                      <dt>Organizasyon</dt>
                      <dd>{org.name}</dd>
                    </div>
                  )}
                  {m.projectId && (
                    <div>
                      <dt>Proje</dt>
                      <dd>{project?.name ?? <code>{m.projectId}</code>}</dd>
                    </div>
                  )}
                  {m.filePath && (
                    <div>
                      <dt>Dosya</dt>
                      <dd>
                        <code>{m.filePath}</code>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Boyut</dt>
                    <dd>≈ {formatNumber(m.tokenCount)} token</dd>
                  </div>
                  {m.tags.length > 0 && (
                    <div>
                      <dt>Etiketler</dt>
                      <dd className="chips">
                        {m.tags.map((t) => (
                          <span key={t} className="badge">
                            {t}
                          </span>
                        ))}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Sahibi</dt>
                    <dd>{isOwner ? "Siz" : (m.ownerName ?? "Başka bir üye")}</dd>
                  </div>
                </dl>
              </div>
            </aside>
          </div>
          <MemoryComments key={m.id} memory={m} />
        </>
      )}
      <ConfirmDialog
        open={confirm}
        title="Bu kayıt silinsin mi?"
        confirmLabel="Kaydı sil"
        busy={busy}
        error={error}
        onConfirm={remove}
        onClose={() => {
          setConfirm(false);
          setError(null);
        }}
      >
        Kayıt hafızadan kaldırılır ve artık aramalarda ya da araçlara verilen bağlamda yer almaz.
      </ConfirmDialog>
    </div>
  );
}
