import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../lib/api.tsx";
import { formatNumber } from "../lib/format.tsx";
import { graphApi, nodeLocation, type GraphMapData, type GraphNode, type GraphRef, type Subsystem } from "../lib/graph-api.tsx";
import { useTheme } from "../lib/theme.tsx";
import { Button, Empty, ErrorState, Loading } from "./ui.tsx";

/**
 * Kod grafiğinin etkileşimli çizimi (canvas, bağımlılıksız kuvvet yerleşimi). En bağlantılı düğümler
 * çizilir; grafiğin tamamı istenmez. Klavye ve ekran okuyucu için aynı bilgi sayfadaki listelerdedir.
 */

const LIMITS = [100, 200, 400];
/** Ayrı renk alan klasör sayısı; kalanlar tek nötr renkte toplanır (styles.css --k-*). */
const COLOR_VARS = ["--k-message", "--k-code", "--k-decision", "--k-note", "--k-conversation", "--k-summary"];
const MAX_TICKS = 320;
const MIN_SCALE = 0.15;
const MAX_SCALE = 6;

interface Body {
  node: GraphNode;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** Klasör grubu (yerleşimde yan yana durur). */
  area: string;
  /** COLOR_VARS sırası; -1 nötr. */
  color: number;
  near: Set<number>;
}
interface View {
  x: number;
  y: number;
  k: number;
}

const EXTERNAL = "Dış kütüphaneler";
const ROOT = "Kök klasör";
/** Dosyanın klasörü, en çok `depth` düzey: "apps/web". Dosyası olmayanlar içe aktarılan kütüphanelerdir. */
const folder = (n: GraphNode, depth: number) =>
  n.file ? n.file.split("/").slice(0, -1).slice(0, depth).join("/") || ROOT : EXTERNAL;

/** Düğümleri klasöre göre gruplar: en az 4 grup veren ilk derinlik (tek paketli depolarda daha derin). */
function areasOf(nodes: GraphNode[]): { of: string[]; top: string[] } {
  let best: { of: string[]; count: Map<string, number>; real: number } = { of: [], count: new Map(), real: -1 };
  for (let depth = 1; depth <= 5; depth++) {
    const of = nodes.map((n) => folder(n, depth));
    const count = new Map<string, number>();
    for (const f of of) count.set(f, (count.get(f) ?? 0) + 1);
    // Kök, dış kütüphaneler ve birkaç dosyalık klasörler derinlik kararını etkilemez.
    const real = [...count].filter(([f, n]) => f !== EXTERNAL && f !== ROOT && n >= nodes.length * 0.03).length;
    if (real > best.real) best = { of, count, real };
    if (real >= 4) break;
  }
  const top = [...best.count.entries()].sort((a, b) => b[1] - a[1]).slice(0, COLOR_VARS.length);
  return { of: best.of, top: top.map(([f]) => f) };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function buildBodies(data: GraphMapData, areas: { of: string[]; top: string[] }): Body[] {
  // Aynı klasör yan yana başlasın diye sıralı sarmal; rastgelelik yok, çizim her açılışta aynıdır.
  const order = data.nodes.map((_, i) => i).sort((a, b) => {
    const ca = areas.of[a]!;
    const cb = areas.of[b]!;
    return ca === cb ? a - b : ca < cb ? -1 : 1;
  });
  const place = new Map(order.map((i, rank) => [i, rank]));
  const bodies = data.nodes.map((node, i): Body => {
    const rank = place.get(i)!;
    const angle = (rank / data.nodes.length) * Math.PI * 2;
    const radius = 120 + (rank % 7) * 34;
    return {
      node,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
      r: clamp(3 + Math.sqrt(node.degree ?? 0) * 0.9, 3.5, 15),
      area: areas.of[i]!,
      color: areas.top.indexOf(areas.of[i]!),
      near: new Set(),
    };
  });
  for (const [a, b] of data.edges) {
    bodies[a]?.near.add(b);
    bodies[b]?.near.add(a);
  }
  return bodies;
}

/** Bir adım: itme + bağ yayı + aynı klasörü toplama + merkeze çekim. */
function step(bodies: Body[], edges: [number, number][], alpha: number, pull: { x: number; y: number }) {
  const n = bodies.length;
  for (let i = 0; i < n; i++) {
    const a = bodies[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = bodies[j]!;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 > 160_000) continue;
      if (d2 < 1) {
        dx = (i % 2 ? 1 : -1) * 0.7;
        dy = (j % 2 ? 1 : -1) * 0.7;
        d2 = 1;
      }
      const gap = a.r + b.r + 6;
      const f = ((900 + (d2 < gap * gap ? 1600 : 0)) * alpha) / d2;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * Math.min(f, 12);
      const fy = (dy / d) * Math.min(f, 12);
      a.vx -= fx;
      a.vy -= fy;
      b.vx += fx;
      b.vy += fy;
    }
  }
  for (const [s, t] of edges) {
    const a = bodies[s]!;
    const b = bodies[t]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const same = a.area === b.area;
    const f = ((d - (same ? 46 : 110)) / d) * alpha * (0.7 / Math.sqrt(Math.min(a.near.size, b.near.size) || 1));
    a.vx += dx * f * 0.5;
    a.vy += dy * f * 0.5;
    b.vx -= dx * f * 0.5;
    b.vy -= dy * f * 0.5;
  }
  const groups = new Map<string, { x: number; y: number; n: number }>();
  for (const b of bodies) {
    const key = b.area;
    const g = groups.get(key) ?? { x: 0, y: 0, n: 0 };
    g.x += b.x;
    g.y += b.y;
    g.n++;
    groups.set(key, g);
  }
  for (const b of bodies) {
    const g = groups.get(b.area)!;
    b.vx += (g.x / g.n - b.x) * 0.05 * alpha - b.x * pull.x * alpha;
    b.vy += (g.y / g.n - b.y) * 0.05 * alpha - b.y * pull.y * alpha;
    b.vx *= 0.62;
    b.vy *= 0.62;
    b.x += b.vx;
    b.y += b.vy;
  }
}

export function GraphMap({
  graph,
  version,
  subsystems,
  selected,
  onSelect,
  onDetails,
}: {
  graph: GraphRef;
  subsystems: Subsystem[];
  /** Grafik yenilenince harita da yeniden okunsun. */
  version: string | null;
  selected: string | null;
  onSelect: (id: string) => void;
  /** Seçili bileşenin ayrıntı bölümüne götürür. */
  onDetails: () => void;
}) {
  const [area, setArea] = useState<string | null>(null);
  const [limit, setLimit] = useState(200);
  const [community, setCommunity] = useState("");
  const [data, setData] = useState<GraphMapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    graphApi
      .map(graph, { limit, community: community || undefined }, ctl.signal)
      .then((d) => {
        setData(d);
        setLoading(false);
      })
      .catch((err) => {
        if ((err as Error)?.name === "AbortError") return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => ctl.abort();
  }, [graph, version, limit, community, retry]);

  /** En kalabalık klasörler renk alır. Yalnızca veriye bağlıdır: özet yenilenince çizim baştan başlamasın. */
  const areas = useMemo(() => areasOf(data?.nodes ?? []), [data]);
  useEffect(() => setArea(null), [data]);

  return (
    <section className="card gmap" aria-labelledby="gmap-title">
      <div className="gmap-head">
        <h2 id="gmap-title">Kod haritası</h2>
        <div className="gmap-tools">
          <select
            className="select"
            aria-label="Alt sistem"
            value={community}
            onChange={(e) => setCommunity(e.target.value)}
          >
            <option value="">Tüm alt sistemler</option>
            {subsystems.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} ({formatNumber(c.size)})
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Gösterilen bileşen sayısı"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            {LIMITS.map((n) => (
              <option key={n} value={n}>
                En çok {n} bileşen
              </option>
            ))}
          </select>
        </div>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => setRetry((x) => x + 1)} />
      ) : !data ? (
        <Loading rows={6} label="Harita yükleniyor…" />
      ) : data.nodes.length === 0 ? (
        <Empty title="Gösterilecek bileşen yok">Bu görünümde kod bileşeni bulunamadı.</Empty>
      ) : (
        <>
          <Canvas
            data={data}
            areas={areas}
            area={area}
            busy={loading}
            selected={selected}
            onSelect={onSelect}
            onDetails={onDetails}
          />
          <div className="gmap-foot">
            <ul className="gmap-legend" aria-label="Klasör renkleri">
              {areas.top.map((f, i) => (
                <li key={f}>
                  <button
                    type="button"
                    aria-pressed={area === f}
                    title={area === f ? "Vurguyu kaldır" : "Bu klasörü vurgula"}
                    onClick={() => setArea(area === f ? null : f)}
                  >
                    <span className="gmap-dot" style={{ background: `var(${COLOR_VARS[i]})` }} aria-hidden="true" />
                    {f}
                  </button>
                </li>
              ))}
            </ul>
            <p className="small muted">
              {data.total > data.nodes.length
                ? `${formatNumber(data.total)} bileşenden en bağlantılı ${formatNumber(data.nodes.length)} tanesi gösteriliyor.`
                : `${formatNumber(data.nodes.length)} bileşen gösteriliyor.`}{" "}
              Ayrıntı için bir noktaya tıklayın, gezinmek için sürükleyin, yakınlaştırmak için fare tekerleğini ya da iki parmağınızı kullanın.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function Canvas({
  data,
  areas,
  area,
  busy,
  selected,
  onSelect,
  onDetails,
}: {
  data: GraphMapData;
  areas: { of: string[]; top: string[] };
  /** Vurgulanan klasör. */
  area: string | null;
  busy: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  onDetails: () => void;
}) {
  const { resolved } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ node: GraphNode; x: number; y: number } | null>(null);
  const live = useRef({ selected, area, onSelect });
  live.current = { selected, area, onSelect };
  const api = useRef<{ draw: () => void; zoom: (f: number) => void; fit: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const bodies = buildBodies(data, areas);
    // Kısa kenara daha güçlü çekim: çizim geniş ekranda yatay, telefonda dikey yayılır.
    const pull = canvas.clientWidth > canvas.clientHeight * 1.2 ? { x: 0.009, y: 0.03 } : { x: 0.034, y: 0.012 };
    const byDegree = bodies.map((_, i) => i).sort((a, b) => bodies[b]!.r - bodies[a]!.r);
    let view: View = { x: 0, y: 0, k: 1 };
    let width = 0;
    let height = 0;
    let hovered = -1;
    let ticks = 0;
    let frame = 0;
    /** Kullanıcı gezinene kadar çizim kendiliğinden sığdırılır. */
    let autoFit = true;

    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const palette = COLOR_VARS.map(v);
    const color = { node: v("--line-strong"), edge: v("--line-strong"), ink: v("--ink"), halo: v("--surface"), accent: v("--accent") };
    const font = css.getPropertyValue("--font-sans");

    function fit() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const b of bodies) {
        x0 = Math.min(x0, b.x - b.r);
        x1 = Math.max(x1, b.x + b.r);
        y0 = Math.min(y0, b.y - b.r);
        y1 = Math.max(y1, b.y + b.r);
      }
      const k = clamp(Math.min((width - 48) / (x1 - x0 || 1), (height - 48) / (y1 - y0 || 1)), MIN_SCALE, 2.2);
      view = { k, x: width / 2 - ((x0 + x1) / 2) * k, y: height / 2 - ((y0 + y1) / 2) * k };
    }

    function draw() {
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const sel = bodies.findIndex((b) => b.node.id === live.current.selected);
      const focus = hovered >= 0 ? hovered : sel;
      const near = focus >= 0 ? bodies[focus]!.near : null;
      const area = live.current.area;
      const isLit = (i: number) => (focus >= 0 ? i === focus || near!.has(i) : area === null || bodies[i]!.area === area);
      const sx = (b: Body) => b.x * view.k + view.x;
      const sy = (b: Body) => b.y * view.k + view.y;

      const lines = (on: boolean) => {
        ctx.beginPath();
        for (const [s, t] of data.edges) {
          if ((focus >= 0 && (s === focus || t === focus)) !== on) continue;
          ctx.moveTo(sx(bodies[s]!), sy(bodies[s]!));
          ctx.lineTo(sx(bodies[t]!), sy(bodies[t]!));
        }
        ctx.strokeStyle = on ? color.accent : color.edge;
        ctx.globalAlpha = on ? 0.9 : focus >= 0 || area !== null ? 0.18 : 0.5;
        ctx.lineWidth = on ? 1.5 : 0.8;
        ctx.stroke();
      };
      lines(false);
      if (focus >= 0) lines(true);

      const scale = clamp(Math.sqrt(view.k), 0.6, 2);
      bodies.forEach((b, i) => {
        ctx.globalAlpha = isLit(i) ? 1 : 0.2;
        ctx.beginPath();
        ctx.arc(sx(b), sy(b), b.r * scale, 0, Math.PI * 2);
        ctx.fillStyle = b.color >= 0 ? palette[b.color]! : color.node;
        ctx.fill();
        if (i === sel || i === hovered) {
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = color.ink;
          ctx.stroke();
        }
      });

      // Etiketler: önce odaktaki, sonra bağlantı sırasıyla; üst üste binen yazılmaz.
      const boxes: [number, number, number, number][] = [];
      ctx.font = `600 12px ${font}`;
      ctx.textAlign = "center";
      ctx.lineJoin = "round";
      const order = focus >= 0 ? [focus, ...byDegree.filter((i) => near!.has(i))] : byDegree.filter(isLit);
      const maxLabels = Math.round(clamp((width / 32) * Math.max(1, view.k), 8, 90));
      let count = 0;
      for (const i of order) {
        if (count >= maxLabels) break;
        const b = bodies[i]!;
        const text = b.node.label.length > 28 ? `${b.node.label.slice(0, 27)}…` : b.node.label;
        const w = ctx.measureText(text).width / 2 + 3;
        const x = sx(b);
        const y = sy(b) - b.r * scale - 5;
        if (x + w < 0 || x - w > width || y < 0 || y - 12 > height) continue;
        const box: [number, number, number, number] = [x - w, y - 12, x + w, y + 3];
        if (boxes.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) continue;
        boxes.push(box);
        ctx.globalAlpha = 1;
        ctx.lineWidth = 4;
        ctx.strokeStyle = color.halo;
        ctx.strokeText(text, x, y);
        ctx.fillStyle = color.ink;
        ctx.fillText(text, x, y);
        count++;
      }
      ctx.globalAlpha = 1;
    }

    function tick() {
      step(bodies, data.edges, Math.pow(1 - ticks / MAX_TICKS, 1.4), pull);
      ticks++;
    }
    function loop() {
      const until = performance.now() + 9;
      do tick();
      while (ticks < MAX_TICKS && performance.now() < until);
      if (autoFit) fit();
      draw();
      frame = ticks < MAX_TICKS ? requestAnimationFrame(loop) : 0;
    }

    function zoomAt(f: number, px: number, py: number) {
      const k = clamp(view.k * f, MIN_SCALE, MAX_SCALE);
      view = { k, x: px - ((px - view.x) / view.k) * k, y: py - ((py - view.y) / view.k) * k };
      autoFit = false;
      draw();
    }

    const resize = new ResizeObserver(() => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const dpr = window.devicePixelRatio || 1;
      width = box.width;
      height = box.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      if (autoFit) fit();
      draw();
    });
    resize.observe(canvas);

    const at = (e: PointerEvent | WheelEvent) => {
      const box = canvas.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    function hit(p: { x: number; y: number }, slack: number): number {
      const scale = clamp(Math.sqrt(view.k), 0.6, 2);
      let best = -1;
      let bestD = Infinity;
      bodies.forEach((b, i) => {
        const d = Math.hypot(b.x * view.k + view.x - p.x, b.y * view.k + view.y - p.y) - b.r * scale;
        if (d < slack && d < bestD) {
          best = i;
          bestD = d;
        }
      });
      return best;
    }

    const pointers = new Map<number, { x: number; y: number }>();
    let moved = 0;
    const setHovered = (i: number) => {
      if (i === hovered) return;
      hovered = i;
      canvas.style.cursor = i >= 0 ? "pointer" : "grab";
      const b = bodies[i];
      setHover(b ? { node: b.node, x: b.x * view.k + view.x, y: b.y * view.k + view.y } : null);
      draw();
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!pointers.size) moved = 0;
      pointers.set(e.pointerId, at(e));
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      const p = at(e);
      const prev = pointers.get(e.pointerId);
      if (!prev) {
        if (e.pointerType === "mouse") setHovered(hit(p, 4));
        return;
      }
      const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
      moved += Math.hypot(p.x - prev.x, p.y - prev.y);
      pointers.set(e.pointerId, p);
      if (moved < 5) return;
      setHovered(-1);
      if (other) {
        const before = Math.hypot(prev.x - other.x, prev.y - other.y) || 1;
        zoomAt(Math.hypot(p.x - other.x, p.y - other.y) / before, (p.x + other.x) / 2, (p.y + other.y) / 2);
      } else {
        view = { ...view, x: view.x + p.x - prev.x, y: view.y + p.y - prev.y };
        autoFit = false;
        draw();
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      if (!p || moved >= 5 || pointers.size) return;
      const i = hit(p, e.pointerType === "mouse" ? 4 : 14);
      if (i >= 0) live.current.onSelect(bodies[i]!.node.id);
    };
    const onCancel = (e: PointerEvent) => void pointers.delete(e.pointerId);
    const onLeave = () => setHovered(-1);
    // Tekerlek imlecin altındaki noktaya yakınlaştırır. Sınıra gelindiyse olay sayfaya bırakılır.
    const onWheel = (e: WheelEvent) => {
      // Firefox tekerleği piksel yerine satır (deltaMode 1) bildirebilir.
      const delta = clamp(e.deltaMode === 0 ? e.deltaY : e.deltaY * 20, -60, 60);
      if (!delta || (delta > 0 ? view.k <= MIN_SCALE : view.k >= MAX_SCALE)) return;
      e.preventDefault();
      const p = at(e);
      zoomAt(Math.exp(-delta * (e.ctrlKey ? 0.006 : 0.004)), p.x, p.y);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onCancel);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    api.current = {
      draw,
      zoom: (f) => zoomAt(f, width / 2, height / 2),
      fit: () => {
        autoFit = true;
        fit();
        draw();
      },
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) while (ticks < MAX_TICKS) tick();
    else frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      api.current = null;
      setHover(null);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [data, areas, resolved]);

  useEffect(() => api.current?.draw(), [selected, area]);

  const current = data.nodes.find((n) => n.id === selected);

  return (
    <div className="gmap-stage" aria-busy={busy || undefined}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Kod haritası: ${data.nodes.length} bileşen, ${data.edges.length} bağlantı. Aynı bileşenler aşağıdaki listede aranabilir.`}
      />
      <div className="gmap-zoom">
        <Button size="sm" aria-label="Yakınlaştır" title="Yakınlaştır" onClick={() => api.current?.zoom(1.35)}>
          +
        </Button>
        <Button size="sm" aria-label="Uzaklaştır" title="Uzaklaştır" onClick={() => api.current?.zoom(1 / 1.35)}>
          −
        </Button>
        <Button size="sm" onClick={() => api.current?.fit()}>
          Sığdır
        </Button>
      </div>
      {selected !== null && (
        <div className="gmap-note">
          <strong>{current ? current.label : "Seçili bileşen bu görünümde yok"}</strong>
          {current && nodeLocation(current) && <span className="small muted">{nodeLocation(current)}</span>}
          <Button size="sm" onClick={onDetails}>
            Ayrıntıya git
          </Button>
        </div>
      )}
      {hover && (
        <div className="gmap-tip" style={{ left: hover.x, top: hover.y }} aria-hidden="true">
          <strong>{hover.node.label}</strong>
          {nodeLocation(hover.node) && <span>{nodeLocation(hover.node)}</span>}
          <span>{formatNumber(hover.node.degree ?? 0)} bağlantı</span>
        </div>
      )}
    </div>
  );
}
