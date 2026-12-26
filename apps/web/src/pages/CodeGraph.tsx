import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import "../graph.css";
import { api, ApiError, errorMessage, MEMORY_KINDS, type MemoryKind, type Project } from "../lib/api.tsx";
import {
  CONFIDENCE_TEXT,
  graphApi,
  nodeLocation,
  STATUS_TEXT,
  type CodeFile,
  type CodeHit,
  type GraphNode,
  type GraphRef,
  type GraphSummary,
  type Neighbor,
  type NodeDetail,
  type Subsystem,
} from "../lib/graph-api.tsx";
import { formatDateTime, formatNumber, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Tabs } from "../components/Capture.tsx";
import { GraphInstall } from "../components/GraphInstall.tsx";
import { GraphMap } from "../components/GraphMap.tsx";
import {
  Alert,
  Button,
  ConfirmDialog,
  CopyButton,
  Empty,
  ErrorState,
  Icon,
  KindTag,
  Loading,
  useToast,
} from "../components/ui.tsx";

const POLL_MS = 3000;
const GROUP_PREVIEW = 8;
const LIST_PREVIEW = 12;
const CODE_CONTEXT_BEFORE = 12;
const CODE_CONTEXT_AFTER = 40;
const CODE_STEP = 120;
const CODE_MAX_SPAN = 400;

type Load<T> = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; data: T };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const isAbort = (err: unknown) => (err as Error)?.name === "AbortError";
const isBusy = (s: GraphSummary | null) => !!s && (s.status === "pending" || s.status === "processing");

/** Menüden giriş (/graph): grafiği olan ilk projeyi, yoksa ilk projeyi açar. */
export function CodeGraphHome() {
  useTitle("Kod grafiği");
  const { state, reload } = useAsync<string | null>(async () => {
    const projects = await api.projects();
    const found = await Promise.all(
      projects.slice(0, 20).map((p) =>
        graphApi.summary({ projectId: p.id }).then(
          (s) => !!s && s.nodeCount > 0,
          () => false,
        ),
      ),
    );
    return (projects[found.indexOf(true)] ?? projects[0])?.id ?? null;
  }, []);
  if (state.status === "ready" && state.data) return <Navigate to={`/graph/${state.data}`} replace />;
  return (
    <div className="page">
      <PageHead title="Kod grafiği" lede="graphify ile çıkarılan kod yapısı: bileşenler ve aralarındaki bağlantılar." />
      {state.status === "error" ? (
        <ErrorState message={state.error} onRetry={reload} />
      ) : state.status === "loading" ? (
        <div className="card">
          <Loading rows={4} label="Projeler yükleniyor…" />
        </div>
      ) : (
        <div className="card">
          <Empty
            title="Önce bir proje oluşturun"
            action={
              <Link className="btn btn-primary" to="/projects">
                Projelere git
              </Link>
            }
          >
            Kod grafiği projeye bağlıdır. Projeyi oluşturduktan sonra deponuzun grafiğini buradan yükleyebilirsiniz.
          </Empty>
        </div>
      )}
    </div>
  );
}

/** Eski adres (/projects/:id/graph) yeni adrese taşınır; seçili bileşen korunur. */
export function CodeGraphRedirect() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/graph/${encodeURIComponent(id)}${search}`} replace />;
}

/* ---------- Sayfa ---------- */

export function CodeGraph() {
  const { id = "" } = useParams();
  const toast = useToast();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const project = projects.find((p) => p.id === id || p.slug === id) ?? null;
  const [summary, setSummary] = useState<Load<GraphSummary | null>>({ status: "loading" });
  const [tab, setTab] = useState<"explore" | "code" | "upload">("explore");
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const owner = params.get("owner") ?? undefined;

  useTitle(project ? `Kod grafiği · ${project.name}` : "Kod grafiği");

  // Proje adı (başlık ve komutlardaki --project için); bulunamazsa kimlikle devam edilir.
  useEffect(() => {
    let alive = true;
    api
      .projects()
      .then((ps) => {
        if (alive) setProjects(ps);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const projectId = project?.id ?? id;
  const graph = useMemo<GraphRef>(() => ({ projectId, owner }), [projectId, owner]);

  /** Başka birinin açtığı grafiğe (ya da kendininkine) geçer; seçili bileşen o grafikte olmayabilir. */
  const pickOwner = useCallback(
    (next: string | null) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          n.delete("node");
          if (next) n.set("owner", next);
          else n.delete("owner");
          return n;
        },
        { replace: true },
      ),
    [setParams],
  );

  const load = useCallback(
    async (signal?: AbortSignal, quiet = false) => {
      if (!quiet) setSummary({ status: "loading" });
      try {
        const data = await graphApi.summary(graph, signal);
        // Sahibi paylaşımı kapatmış: varsayılan grafiğe dön.
        if (!data && graph.owner) return pickOwner(null);
        setSummary({ status: "ready", data });
      } catch (err) {
        if (isAbort(err)) return;
        // Yoklama sırasında geçici hata: son bilinen durumu koru.
        if (quiet) return;
        setSummary({ status: "error", error: errorMessage(err) });
      }
    },
    [graph, pickOwner],
  );

  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    return () => ctl.abort();
  }, [load]);

  // İşlenirken 3 saniyede bir yokla; sekme gizliyse istek atmadan bekle.
  const data = summary.status === "ready" ? summary.data : null;
  const busy = isBusy(data);
  useEffect(() => {
    if (!busy) return;
    const ctl = new AbortController();
    const t = setInterval(() => {
      if (!document.hidden) void load(ctl.signal, true);
    }, POLL_MS);
    return () => {
      clearInterval(t);
      ctl.abort();
    };
  }, [busy, load]);

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await graphApi.deleteGraph(projectId);
      setConfirm(false);
      toast("Kod grafiği silindi");
      // Üyelerden birinin açtığı grafik varsa ona geçilir.
      if (owner) pickOwner(null);
      else await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setConfirm(false);
        toast("Yalnız kendi grafiğinizi silebilirsiniz.");
      } else setDeleteError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const hasGraph = !!data && (data.status === "ready" || data.nodeCount > 0);
  const canDelete = !!data && data.canManage !== false;

  return (
    <div className="page">
      <PageHead
        title="Kod grafiği"
        lede={
          <>
            {project ? <strong>{project.name}</strong> : "Proje"} için graphify ile çıkarılmış kod yapısı: bileşenler, aralarındaki
            bağlantılar ve onlara bağlı hafıza kayıtları.
          </>
        }
        actions={
          <>
            {projects.length > 1 && (
              <select
                className="select graph-switch"
                aria-label="Proje"
                value={project?.id ?? ""}
                onChange={(e) => {
                  setTab("explore");
                  void navigate(`/graph/${e.target.value}`);
                }}
              >
                {!project && <option value="">Proje seçin</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            {canDelete && (
              <Button variant="ghost" icon="trash" onClick={() => setConfirm(true)}>
                Grafiği sil
              </Button>
            )}
          </>
        }
      />

      {summary.status === "loading" ? (
        <div className="card">
          <Loading rows={4} label="Kod grafiği yükleniyor…" />
        </div>
      ) : summary.status === "error" ? (
        <ErrorState message={summary.error} onRetry={() => void load()} />
      ) : !data ? (
        <section className="card card-pad stack" aria-labelledby="graph-empty">
          <div className="stack graph-empty">
            <h2 id="graph-empty">Bu projede henüz kod grafiği yok</h2>
            <p className="muted">
              Kod grafiği, deponuzdaki dosya, sınıf ve fonksiyonları ve aralarındaki çağrı/içe aktarma ilişkilerini MINDCORE'a
              taşır. Asistanınız “bu fonksiyonu kim çağırıyor, bununla ilgili neye karar vermiştik” sorularını tek bağlantı
              üzerinden yanıtlar.
            </p>
          </div>
          <p className="muted">
            Yüklediğiniz grafik ve kaynak kod yalnız size görünür; isterseniz sonra organizasyon üyelerine açabilirsiniz.
          </p>
          <GraphInstall projectSlug={project?.slug} />
        </section>
      ) : (
        <>
          <StatusCard summary={data} />
          {hasGraph && (
            <Visibility
              projectId={projectId}
              summary={data}
              owner={owner}
              onPick={pickOwner}
              onChanged={(shared) =>
                setSummary((s) => (s.status === "ready" && s.data ? { ...s, data: { ...s.data, shared } } : s))
              }
            />
          )}

          {data.status === "failed" && !hasGraph ? (
            <section className="card card-pad stack" aria-label="Yeniden yükleme">
              <GraphInstall projectSlug={project?.slug} />
            </section>
          ) : (
            <div className="stack">
              <Tabs
                label="Kod grafiği görünümü"
                value={tab}
                onChange={setTab}
                tabs={[
                  { id: "explore", label: "Keşfet" },
                  { id: "code", label: "Kodda ara" },
                  { id: "upload", label: data.mine ? "Güncelle" : "Grafiğimi yükle" },
                ]}
              />
              {tab === "explore" &&
                (hasGraph ? (
                  <Explore graph={graph} summary={data} />
                ) : (
                  <div className="card">
                    <Loading rows={3} label="Grafik işleniyor…" />
                  </div>
                ))}
              {tab === "code" && <CodeSearch graph={graph} hasSource={data.hasSource} />}
              {tab === "upload" && (
                <section className="card card-pad stack" role="tabpanel" aria-label="Güncelle">
                  <p>
                    {data.mine
                      ? "Her yükleme yeni bir anlık görüntü oluşturur ve hazır olunca öncekinin yerini alır. Görünürlük ayarınız değişmez."
                      : "Yükleyeceğiniz grafik size ait olur ve yalnız size görünür. Şu an baktığınız paylaşılan grafik değişmez."}
                  </p>
                  <GraphInstall projectSlug={project?.slug} />
                </section>
              )}
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirm}
        title="Kod grafiği silinsin mi?"
        confirmLabel="Grafiği sil"
        busy={deleting}
        error={deleteError}
        onConfirm={() => void remove()}
        onClose={() => {
          setConfirm(false);
          setDeleteError(null);
        }}
      >
        Size ait grafik ve saklanan kaynak kod anlık görüntüsü kalıcı olarak silinir; üyelere açtıysanız onlar da göremez. Hafıza kayıtlarınız silinmez; koda bağlantıları
        yeni bir grafik yüklendiğinde geri gelir.
      </ConfirmDialog>
    </div>
  );
}

/* ---------- Görünürlük: kimin grafiği, kim görüyor ---------- */

function Visibility({
  projectId,
  summary: s,
  owner,
  onPick,
  onChanged,
}: {
  projectId: string;
  summary: GraphSummary;
  owner: string | undefined;
  onPick: (owner: string | null) => void;
  onChanged: (shared: boolean) => void;
}) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(shared: boolean) {
    setBusy(true);
    setError(null);
    try {
      await graphApi.setShared(projectId, shared);
      setAsking(false);
      onChanged(shared);
      toast(shared ? "Grafik üyelere açıldı" : "Grafik artık yalnız size görünüyor");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const name = s.ownerName ?? "Bir üye";
  const current = owner ?? s.graphs[0]?.ownerId ?? "";
  return (
    <section className="card card-pad graph-visibility" aria-label="Görünürlük">
      <div className="graph-visibility-text">
        <strong>{!s.mine ? `${name} paylaştı` : s.shared ? "Üyelere açık" : "Yalnız siz görüyorsunuz"}</strong>
        <span className="muted">
          {!s.mine
            ? "Bu grafik size ait değil; yalnız sahibi değiştirebilir ya da kapatabilir."
            : s.shared
              ? "Organizasyonun tüm üyeleri bu grafiği ve kaynak kodu görebilir."
              : "Grafik ve kaynak kod diğer üyelere kapalı."}
        </span>
        {error && !asking && <Alert tone="error">{error}</Alert>}
      </div>
      {s.graphs.length > 1 && (
        <select
          className="select graph-switch"
          aria-label="Kimin grafiği"
          value={current}
          onChange={(e) => onPick(e.target.value === s.graphs[0]?.ownerId ? null : e.target.value)}
        >
          {s.graphs.map((g) => (
            <option key={g.ownerId} value={g.ownerId}>
              {g.mine ? "Benim grafiğim" : g.ownerName}
            </option>
          ))}
        </select>
      )}
      {s.mine && (
        <Button disabled={busy} onClick={() => (s.shared ? void change(false) : setAsking(true))}>
          {s.shared ? "Yalnız bana kapat" : "Üyelere aç"}
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        title="Grafik üyelere açılsın mı?"
        confirmLabel="Üyelere aç"
        tone="primary"
        busy={busy}
        error={error}
        onConfirm={() => void change(true)}
        onClose={() => {
          setAsking(false);
          setError(null);
        }}
      >
        Bu organizasyonun şimdiki ve sonradan katılacak tüm üyeleri grafiği ve birlikte yüklenen kaynak kodu görebilir; bağladıkları
        yapay zekâ araçları da okuyabilir. Sonraki yüklemeleriniz de açık kalır. İstediğiniz an yeniden kapatabilirsiniz.
      </ConfirmDialog>
    </section>
  );
}

/* ---------- Durum kartı ---------- */

function StatusCard({ summary: s }: { summary: GraphSummary }) {
  return (
    <section className="stack" aria-label="Grafik durumu">
      <div className="stats graph-stats">
        <div className="stat">
          <span className="stat-label">Durum</span>
          <span>
            <span className={`gbadge gbadge-${s.status}`}>
              {isBusy(s) && <span className="spinner" aria-hidden="true" />}
              {STATUS_TEXT[s.status]}
            </span>
          </span>
          {s.uploadedAt && (
            <span className="stat-sub" title={formatDateTime(s.uploadedAt)}>
              Yüklendi: {formatRelative(s.uploadedAt)}
            </span>
          )}
        </div>
        <div className="stat">
          <span className="stat-label">Bileşen (düğüm)</span>
          <span className="stat-value">{formatNumber(s.nodeCount)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Bağlantı</span>
          <span className="stat-value">{formatNumber(s.edgeCount)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Kaynak</span>
          <span className="graph-meta">
            {s.commitSha ? (
              <code title={s.commitSha}>{s.commitSha.slice(0, 10)}</code>
            ) : (
              <span className="muted">Commit bilgisi yok</span>
            )}
          </span>
          <span className="stat-sub">
            {s.fileCount != null ? `${formatNumber(s.fileCount)} dosya` : s.hasSource === false ? "Kaynak kod yüklenmedi" : ""}
            {s.graphifyVersion ? `${s.fileCount != null || s.hasSource === false ? " · " : ""}graphify ${s.graphifyVersion}` : ""}
          </span>
        </div>
      </div>
      <div aria-live="polite">
        {isBusy(s) && (
          <Alert tone="info">
            {s.status === "pending" ? "Yükleme sırada." : "Grafik işleniyor."} Bu sayfa her 3 saniyede kendini yeniler;
            beklemeniz gerekmez, işlem arka planda sürer.
          </Alert>
        )}
        {s.status === "failed" && (
          <Alert tone="error">
            Son yükleme işlenemedi{s.error ? `: ${s.error}` : "."} Grafiği yeniden oluşturup tekrar yükleyin.
          </Alert>
        )}
      </div>
    </section>
  );
}

/* ---------- Keşfet: arama, en bağlantılılar, alt sistemler, ayrıntı ---------- */

function Explore({ graph, summary }: { graph: GraphRef; summary: GraphSummary }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get("node");
  const detailRef = useRef<HTMLElement>(null);

  const showDetails = useCallback((always = false) => {
    requestAnimationFrame(() => {
      const el = detailRef.current;
      if (!el) return;
      // Dar ekranda ayrıntı listenin altında: oraya kaydır ve odağı taşı.
      if (always || window.matchMedia("(max-width: 860px)").matches) el.scrollIntoView({ block: "start", behavior: "smooth" });
      el.focus({ preventScroll: true });
    });
  }, []);

  /** Haritadan seçim sayfayı kaydırmaz; harita görünür kalır. */
  const mark = useCallback(
    (nodeId: string) => {
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          n.set("node", nodeId);
          return n;
        },
        { replace: false },
      );
    },
    [setParams],
  );
  const select = useCallback(
    (nodeId: string) => {
      mark(nodeId);
      showDetails();
    },
    [mark, showDetails],
  );

  return (
    <div className="stack" role="tabpanel" aria-label="Keşfet">
      <GraphMap
        graph={graph}
        version={summary.uploadedAt}
        subsystems={summary.subsystems}
        selected={selected}
        onSelect={mark}
        onDetails={() => showDetails(true)}
      />
      <div className="graph-explore">
        <div className="stack graph-side">
          <NodeSearch graph={graph} selected={selected} onSelect={select} hubs={summary.topHubs} />
          {summary.subsystems.length > 0 && (
            <Subsystems items={summary.subsystems} selected={selected} onSelect={select} />
          )}
        </div>
        <section
          ref={detailRef}
          tabIndex={-1}
          className="card graph-detail"
          aria-label="Bileşen ayrıntısı"
        >
          {selected ? (
            <NodeDetailView key={selected} graph={graph} nodeId={selected} onSelect={select} />
          ) : (
            <Empty title="Bir bileşen seçin">
              Haritada bir noktaya tıklayın, arayın ya da en bağlantılı bileşenlerden birini seçin: dosya ve satırı, bağlantıları ve ona bağlı hafıza
              kayıtları burada görünür.
            </Empty>
          )}
        </section>
      </div>
    </div>
  );
}

function NodeButton({ node, active, onSelect }: { node: GraphNode; active: boolean; onSelect: (id: string) => void }) {
  const loc = nodeLocation(node);
  return (
    <button
      type="button"
      className="gnode"
      aria-current={active || undefined}
      onClick={() => onSelect(node.id)}
    >
      <span className="gnode-main">
        <span className="gnode-label">{node.label}</span>
        {node.kind && <span className="gkind">{node.kind}</span>}
      </span>
      {loc && <span className="gnode-loc">{loc}</span>}
      {node.degree != null && (
        <span className="gnode-deg" aria-label={`${node.degree} bağlantı`}>
          {formatNumber(node.degree)}
        </span>
      )}
    </button>
  );
}

function NodeSearch({
  graph,
  selected,
  onSelect,
  hubs,
}: {
  graph: GraphRef;
  selected: string | null;
  onSelect: (id: string) => void;
  hubs: GraphNode[];
}) {
  const inputId = useId();
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 250);
  const [res, setRes] = useState<Load<GraphNode[]> | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (dq.length < 2) {
      setRes(null);
      return;
    }
    const ctl = new AbortController();
    setRes({ status: "loading" });
    graphApi
      .search(graph, dq, ctl.signal)
      .then((data) => setRes({ status: "ready", data }))
      .catch((err) => {
        if (!isAbort(err)) setRes({ status: "error", error: errorMessage(err) });
      });
    return () => ctl.abort();
  }, [dq, graph]);

  const visibleHubs = showAll ? hubs : hubs.slice(0, LIST_PREVIEW);

  return (
    <section className="card graph-panel" aria-labelledby={`${inputId}-h`}>
      <div className="graph-panel-head">
        <h2 id={`${inputId}-h`}>{res ? "Arama sonuçları" : "En bağlantılı bileşenler"}</h2>
      </div>
      <div className="graph-search">
        <Icon name="search" size={16} className="graph-search-icon" />
        <label htmlFor={inputId} className="sr-only">
          Bileşen ara
        </label>
        <input
          id={inputId}
          className="input"
          type="search"
          placeholder="Sınıf, fonksiyon ya da dosya ara…"
          autoComplete="off"
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQ("");
          }}
        />
      </div>
      <div aria-live="polite" aria-busy={res?.status === "loading" || undefined}>
        {res === null ? (
          hubs.length === 0 ? (
            <p className="small muted graph-pad">Bağlantı bilgisi henüz yok. Bir bileşen arayın.</p>
          ) : (
            <>
              <ul className="gnode-list" aria-label="En bağlantılı bileşenler">
                {visibleHubs.map((n) => (
                  <li key={n.id}>
                    <NodeButton node={n} active={n.id === selected} onSelect={onSelect} />
                  </li>
                ))}
              </ul>
              {hubs.length > LIST_PREVIEW && (
                <div className="graph-pad">
                  <Button size="sm" variant="ghost" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll}>
                    {showAll ? "Daha az göster" : `Tümünü göster (${hubs.length})`}
                  </Button>
                </div>
              )}
            </>
          )
        ) : res.status === "loading" ? (
          <Loading rows={3} label="Aranıyor…" />
        ) : res.status === "error" ? (
          <div className="graph-pad">
            <Alert tone="error">{res.error}</Alert>
          </div>
        ) : res.data.length === 0 ? (
          <p className="small muted graph-pad">“{dq}” için bileşen bulunamadı.</p>
        ) : (
          <>
            <p className="sr-only">{res.data.length} sonuç</p>
            <ul className="gnode-list" aria-label="Arama sonuçları">
              {res.data.map((n) => (
                <li key={n.id}>
                  <NodeButton node={n} active={n.id === selected} onSelect={onSelect} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function Subsystems({
  items,
  selected,
  onSelect,
}: {
  items: Subsystem[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const sorted = useMemo(() => [...items].sort((a, b) => b.size - a.size), [items]);
  const max = sorted[0]?.size || 1;
  const visible = showAll ? sorted : sorted.slice(0, LIST_PREVIEW);
  const headId = useId();

  return (
    <section className="card graph-panel" aria-labelledby={headId}>
      <div className="graph-panel-head">
        <h2 id={headId}>Alt sistemler</h2>
        <span className="small muted">{formatNumber(items.length)}</span>
      </div>
      <ul className="gsub-list">
        {visible.map((s) => {
          const expandable = s.nodes.length > 0;
          const isOpen = open === s.id;
          const body = (
            <>
              <span className="gsub-row">
                <span className="gsub-label">{s.label}</span>
                <span className="gsub-size">{formatNumber(s.size)}</span>
              </span>
              <span className="gsub-bar" aria-hidden="true">
                <span style={{ width: `${Math.max(4, (s.size / max) * 100)}%` }} />
              </span>
            </>
          );
          return (
            <li key={s.id}>
              {expandable ? (
                <button
                  type="button"
                  className="gsub"
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : s.id)}
                >
                  {body}
                </button>
              ) : (
                <div className="gsub">{body}</div>
              )}
              {isOpen && (
                <ul className="gnode-list gnode-list-nested" aria-label={`${s.label} bileşenleri`}>
                  {s.nodes.slice(0, LIST_PREVIEW).map((n) => (
                    <li key={n.id}>
                      <NodeButton node={n} active={n.id === selected} onSelect={onSelect} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {sorted.length > LIST_PREVIEW && (
        <div className="graph-pad">
          <Button size="sm" variant="ghost" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll}>
            {showAll ? "Daha az göster" : `Tümünü göster (${sorted.length})`}
          </Button>
        </div>
      )}
    </section>
  );
}

/* ---------- Bileşen ayrıntısı ---------- */

function ConfidenceBadge({ n }: { n: Neighbor }) {
  const t = CONFIDENCE_TEXT[n.confidence];
  const score = n.confidenceScore != null ? ` (%${Math.round(n.confidenceScore * 100)})` : "";
  return (
    <span className={`gconf gconf-${n.confidence.toLowerCase()}`} title={`${t.hint}${score}`}>
      {t.label}
      <span className="sr-only">: {t.hint}</span>
    </span>
  );
}

function NeighborGroup({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: Neighbor[];
  onSelect: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, GROUP_PREVIEW);
  return (
    <div className="gnb-group">
      <h4>
        {title} <span className="muted">({formatNumber(items.length)})</span>
      </h4>
      <ul className="gnb-list">
        {shown.map((n, i) => (
          <li key={`${n.node.id}-${i}`}>
            <button type="button" className="gnb" onClick={() => onSelect(n.node.id)}>
              <span className="gnb-label">{n.node.label}</span>
              {n.node.file && <span className="gnode-loc">{nodeLocation(n.node)}</span>}
            </button>
            <ConfidenceBadge n={n} />
          </li>
        ))}
      </ul>
      {items.length > GROUP_PREVIEW && (
        <Button size="sm" variant="ghost" onClick={() => setAll((x) => !x)} aria-expanded={all}>
          {all ? "Daha az göster" : `${formatNumber(items.length - GROUP_PREVIEW)} tane daha`}
        </Button>
      )}
    </div>
  );
}

const memoryKind = (k: string | null): MemoryKind | null =>
  k && (MEMORY_KINDS as readonly string[]).includes(k) ? (k as MemoryKind) : null;

function NodeDetailView({
  graph,
  nodeId,
  onSelect,
}: {
  graph: GraphRef;
  nodeId: string;
  onSelect: (id: string) => void;
}) {
  const [state, setState] = useState<Load<NodeDetail>>({ status: "loading" });
  const [showCode, setShowCode] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setState({ status: "loading" });
    graphApi
      .node(graph, nodeId, ctl.signal)
      .then((data) => setState({ status: "ready", data }))
      .catch((err) => {
        if (!isAbort(err)) setState({ status: "error", error: errorMessage(err) });
      });
    return () => ctl.abort();
  }, [graph, nodeId, retry]);

  const groups = useMemo(() => {
    if (state.status !== "ready") return [];
    const m = new Map<string, Neighbor[]>();
    for (const n of state.data.neighbors) {
      const k = `${n.direction}\u0000${n.relation}`;
      const arr = m.get(k);
      if (arr) arr.push(n);
      else m.set(k, [n]);
    }
    return [...m.entries()]
      .map(([k, items]) => {
        const [dir, relation] = k.split("\u0000") as ["in" | "out", string];
        return { key: k, dir, relation, items };
      })
      .sort((a, b) => (a.dir === b.dir ? b.items.length - a.items.length : a.dir === "out" ? -1 : 1));
  }, [state]);

  if (state.status === "loading") return <Loading rows={5} label="Bileşen yükleniyor…" />;
  if (state.status === "error") return <ErrorState message={state.error} onRetry={() => setRetry((x) => x + 1)} />;

  const { node, neighbors, neighborTotal, memories } = state.data;
  const loc = nodeLocation(node);
  const sub = node.communityLabel ?? (node.community != null ? `Alt sistem ${node.community}` : null);

  return (
    <div className="stack graph-detail-body">
      <header className="stack gd-head">
        <div className="row">
          <h3 className="gd-title">{node.label}</h3>
          {node.kind && <span className="gkind">{node.kind}</span>}
        </div>
        <dl className="gd-meta">
          {loc && (
            <>
              <dt>Konum</dt>
              <dd>
                <code>{loc}</code>
              </dd>
            </>
          )}
          {sub && (
            <>
              <dt>Alt sistem</dt>
              <dd>{sub}</dd>
            </>
          )}
          <dt>Bağlantı</dt>
          <dd>{formatNumber(node.degree ?? neighborTotal ?? neighbors.length)}</dd>
        </dl>
        <div className="row">
          {node.file && (
            <Button size="sm" icon="chevron" aria-expanded={showCode} onClick={() => setShowCode((x) => !x)}>
              {showCode ? "Kodu gizle" : "Kodu göster"}
            </Button>
          )}
          {loc && <CopyButton text={loc} label="Konumu kopyala" />}
        </div>
      </header>

      {showCode && node.file && (
        <CodeViewer graph={graph} path={node.file} focusFrom={node.line ?? 1} focusTo={node.endLine ?? node.line} />
      )}

      <section className="stack" aria-label="Bağlantılar">
        <h3 className="gd-h">Bağlantılar</h3>
        {neighbors.length === 0 ? (
          <p className="small muted">Bu bileşenin kayıtlı bağlantısı yok.</p>
        ) : (
          <>
            {groups.map((g) => (
              <NeighborGroup
                key={g.key}
                title={`${g.dir === "out" ? "→" : "←"} ${g.relation} · ${g.dir === "out" ? "giden" : "gelen"}`}
                items={g.items}
                onSelect={onSelect}
              />
            ))}
            {neighborTotal != null && neighborTotal > neighbors.length && (
              <p className="small muted">
                {formatNumber(neighbors.length)} / {formatNumber(neighborTotal)} bağlantı gösteriliyor. Tamamı için asistanda{" "}
                <code>code_explain</code> ya da <code>code_impact</code> kullanın.
              </p>
            )}
          </>
        )}
      </section>

      <section className="stack" aria-label="Bağlı hafıza kayıtları">
        <h3 className="gd-h">Bağlı hafıza kayıtları</h3>
        {memories.length === 0 ? (
          <p className="small muted">
            Bu bileşene bağlı kayıt yok. Kayıtlar, içeriklerinde bu dosya ya da sembol geçtiğinde kendiliğinden bağlanır.
          </p>
        ) : (
          <ul className="gmem-list">
            {memories.map((m) => {
              const k = memoryKind(m.kind);
              return (
                <li key={m.id}>
                  <Link className="gmem" to={`/memories/${encodeURIComponent(m.id)}`}>
                    <span className="row">
                      {k && <KindTag kind={k} />}
                      <span className="gmem-title">{m.title ?? m.snippet?.slice(0, 80) ?? "Başlıksız kayıt"}</span>
                    </span>
                    {m.title && m.snippet && <span className="small muted gmem-snippet">{m.snippet}</span>}
                    {m.occurredAt && <span className="small muted">{formatRelative(m.occurredAt)}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- Kod görüntüleyici ---------- */

function CodeViewer({
  graph,
  path,
  focusFrom,
  focusTo,
}: {
  graph: GraphRef;
  path: string;
  focusFrom: number;
  focusTo: number | null;
}) {
  const hlTo = Math.max(focusFrom, focusTo ?? focusFrom);
  // İstenen pencere en fazla CODE_MAX_SPAN satır; dosyanın tamamı asla istenmez.
  const [range, setRange] = useState(() => {
    const from = Math.max(1, focusFrom - CODE_CONTEXT_BEFORE);
    return { from, to: Math.min(from + CODE_MAX_SPAN - 1, hlTo + CODE_CONTEXT_AFTER) };
  });
  const [state, setState] = useState<Load<CodeFile>>({ status: "loading" });
  const boxRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const ctl = new AbortController();
    setState((s) => (s.status === "ready" ? s : { status: "loading" }));
    graphApi
      .codeFile(graph, path, range.from, range.to, ctl.signal)
      .then((data) => setState({ status: "ready", data }))
      .catch((err) => {
        if (!isAbort(err)) setState({ status: "error", error: errorMessage(err) });
      });
    return () => ctl.abort();
  }, [graph, path, range]);

  // İlk yüklemede vurgulu satırı kutunun içinde görünür yap (sayfayı kaydırmadan).
  useLayoutEffect(() => {
    if (state.status !== "ready" || scrolled.current) return;
    const box = boxRef.current;
    const hl = box?.querySelector<HTMLElement>("[data-hl]");
    if (box && hl) box.scrollTop = Math.max(0, hl.offsetTop - 48);
    scrolled.current = true;
  }, [state]);

  const file = state.status === "ready" ? state.data : null;
  const first = file?.from ?? range.from;
  const last = file ? first + file.lines.length - 1 : range.to;
  const canPrev = first > 1;
  const canNext = file ? (file.totalLines != null ? last < file.totalLines : file.lines.length >= range.to - range.from + 1) : false;

  return (
    <div className="code gcode">
      <div className="code-head">
        <span id={titleId} className="gcode-path">
          {path}
          {file && file.lines.length > 0 && (
            <span className="muted">
              {" "}
              · {first}–{last}
              {file.totalLines != null ? ` / ${formatNumber(file.totalLines)}` : ""}
            </span>
          )}
        </span>
        {file && <CopyButton text={file.lines.join("\n")} />}
      </div>
      {state.status === "error" ? (
        <div className="graph-pad">
          <Alert tone="error">
            {state.error} Kaynak kod yüklenmemiş olabilir (<code>--no-source</code>).
          </Alert>
        </div>
      ) : !file ? (
        <Loading rows={4} label="Kod yükleniyor…" />
      ) : (
        <>
          {canPrev && (
            <button
              type="button"
              className="gcode-more"
              onClick={() =>
                setRange((r) => {
                  const from = Math.max(1, r.from - CODE_STEP);
                  return { from, to: Math.min(r.to, from + CODE_MAX_SPAN - 1) };
                })
              }
            >
              Önceki {CODE_STEP} satır
            </button>
          )}
          <div
            ref={boxRef}
            className="gcode-box"
            role="region"
            aria-labelledby={titleId}
            tabIndex={0}
          >
            <pre>
              {file.lines.map((text, i) => {
                const n = first + i;
                const hl = n >= focusFrom && n <= hlTo;
                return (
                  <span key={n} className="gline" data-hl={hl || undefined}>
                    <span className="gline-n" aria-hidden="true">
                      {n}
                    </span>
                    <span className="gline-t">{text || " "}</span>
                    {"\n"}
                  </span>
                );
              })}
            </pre>
          </div>
          {canNext && (
            <button
              type="button"
              className="gcode-more"
              onClick={() =>
                setRange((r) => {
                  const to = r.to + CODE_STEP;
                  return { from: Math.max(r.from, to - CODE_MAX_SPAN + 1), to };
                })
              }
            >
              Sonraki {CODE_STEP} satır
            </button>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Kodda metin araması ---------- */

function CodeSearch({ graph, hasSource }: { graph: GraphRef; hasSource: boolean | null }) {
  const inputId = useId();
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const [res, setRes] = useState<Load<CodeHit[]> | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    setOpen(null);
    if (dq.length < 2) {
      setRes(null);
      return;
    }
    const ctl = new AbortController();
    setRes({ status: "loading" });
    graphApi
      .codeSearch(graph, dq, ctl.signal)
      .then((data) => setRes({ status: "ready", data }))
      .catch((err) => {
        if (!isAbort(err)) setRes({ status: "error", error: errorMessage(err) });
      });
    return () => ctl.abort();
  }, [dq, graph]);

  if (hasSource === false) {
    return (
      <div className="card card-pad" role="tabpanel" aria-label="Kodda ara">
        <Alert tone="info">
          Bu grafikle birlikte kaynak kod yüklenmemiş (<code>--no-source</code>). Kod araması ve kod görüntüleme için grafiği
          kaynak koduyla yeniden yükleyin.
        </Alert>
      </div>
    );
  }

  return (
    <section className="card graph-panel" role="tabpanel" aria-label="Kodda ara">
      <div className="graph-search">
        <Icon name="search" size={16} className="graph-search-icon" />
        <label htmlFor={inputId} className="sr-only">
          Kodda metin ara
        </label>
        <input
          id={inputId}
          className="input mono"
          type="search"
          placeholder="Kodda metin ara (ör. createSession)"
          autoComplete="off"
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div aria-live="polite" aria-busy={res?.status === "loading" || undefined}>
        {res === null ? (
          <p className="small muted graph-pad">
            Yüklenen anlık görüntüdeki git'te takip edilen dosyalarda arar. En az 2 karakter yazın.
          </p>
        ) : res.status === "loading" ? (
          <Loading rows={3} label="Aranıyor…" />
        ) : res.status === "error" ? (
          <div className="graph-pad">
            <Alert tone="error">{res.error}</Alert>
          </div>
        ) : res.data.length === 0 ? (
          <p className="small muted graph-pad">“{dq}” kodda bulunamadı.</p>
        ) : (
          <ul className="ghit-list" aria-label={`${res.data.length} sonuç`}>
            {res.data.map((h, i) => {
              const key = `${h.path}:${h.line}:${i}`;
              const isOpen = open === key;
              return (
                <li key={key} className="ghit">
                  <div className="ghit-head">
                    <code className="ghit-loc">
                      {h.path}:{h.line}
                    </code>
                    <Button size="sm" variant="ghost" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : key)}>
                      {isOpen ? "Gizle" : "Kodu göster"}
                    </Button>
                  </div>
                  {isOpen ? (
                    <CodeViewer graph={graph} path={h.path} focusFrom={h.line} focusTo={h.line} />
                  ) : (
                    <pre className="ghit-ctx">
                      {h.before.map((t, j) => (
                        <span key={`b${j}`} className="muted">
                          {t}
                          {"\n"}
                        </span>
                      ))}
                      <mark>{h.text}</mark>
                      {h.after.map((t, j) => (
                        <span key={`a${j}`} className="muted">
                          {"\n"}
                          {t}
                        </span>
                      ))}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
