/**
 * `mindcore graph push`: graphify-out/graph.json'ı gzip'leyip, git'te takip edilen kaynak kodu
 * (`git archive`) akış hâlinde tek kullanımlık yükleme adresine gönderir, işlemeyi başlatır ve
 * bitene kadar durumu izler. Dosyalar belleğe alınmaz.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, createReadStream, existsSync, openSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createGzip } from "node:zlib";
import { completeUpload, streamUpload, type Session } from "./api.ts";
import { AuthRequired, CliError } from "./errors.ts";
import { repoInfo, type RepoInfo } from "./git.ts";
import { describeProjects, detectProject, matchProject, type ProjectRef } from "./project.ts";
import { interpretStatus, type StatusView } from "./status.ts";
import type { Ui } from "./ui.ts";

export const GRAPH_RELATIVE = join("graphify-out", "graph.json");
export const GRAPHIFY_INSTALL_HINT = "graphify kurulu değil. Kurmak için: uv tool install graphifyy  (ya da: pipx install graphifyy)";

export interface PushOptions {
  project?: string;
  dir: string;
  build: boolean;
  source: boolean;
  quiet: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function graphifyInstalled(): boolean {
  const r = spawnSync("graphify", ["--help"], { stdio: "ignore", windowsHide: true });
  return !r.error;
}

/** graph varsa `graphify update .`, yoksa `graphify extract . --code-only`. */
export function graphifyArgs(graphExists: boolean): string[] {
  return graphExists ? ["update", "."] : ["extract", ".", "--code-only"];
}

function runGraphify(dir: string, graphPath: string, ui: Ui) {
  if (!graphifyInstalled()) throw new CliError(GRAPHIFY_INSTALL_HINT);
  const args = graphifyArgs(existsSync(graphPath));
  ui.info(`graphify ${args.join(" ")} çalışıyor…`);
  const r = spawnSync("graphify", args, { cwd: dir, stdio: ui.quiet ? "ignore" : "inherit", windowsHide: true });
  if (r.error || r.status !== 0) throw new CliError(`graphify başarısız oldu (çıkış kodu ${r.status ?? "?"}).`);
}

/** Proje: --project → depo (origin / klasör adı) → etkileşimli seçim → hata. */
export async function resolveProjectFor(session: Session, opt: PushOptions, repo: RepoInfo | null, ui: Ui): Promise<ProjectRef> {
  const projects = await session.listProjects();
  if (opt.project) {
    const m = matchProject(projects, opt.project);
    if (m.kind === "found") return m.project;
    if (m.kind === "ambiguous") {
      throw new CliError(`"${opt.project}" birden fazla projeyle eşleşti; id verin:\n${describeProjects(m.candidates)}`);
    }
    throw new CliError(`Proje bulunamadı: ${opt.project}\nErişebildikleriniz:\n${describeProjects(projects)}`);
  }
  const folderName = basename(repo?.root ?? resolve(opt.dir));
  const m = detectProject(projects, { folderName, remoteUrl: repo?.remoteUrl });
  if (m.kind === "found") return m.project;
  const candidates = m.kind === "ambiguous" ? m.candidates : projects;
  if (candidates.length > 0 && ui.interactive) {
    const chosen = await ui.choose(
      `"${folderName}" için proje bulunamadı. Hangi projeye yüklensin?`,
      candidates.map((p) => `${p.slug} — ${p.name}`),
    );
    return candidates[chosen]!;
  }
  throw new CliError(
    `"${folderName}" klasörü bir projeyle eşleşmedi. --project <slug|id> verin.\nErişebildikleriniz:\n${describeProjects(projects)}`,
  );
}

/** Kanca arka arkaya tetiklenirse (rebase, çoklu commit) yüklemeler üst üste binmesin. */
function tryPushLock(gitDir: string | undefined): (() => void) | null | undefined {
  if (!gitDir) return undefined;
  const lock = join(gitDir, "mindcore-push.lock");
  try {
    if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30 * 60_000) rmSync(lock, { force: true });
    const fd = openSync(lock, "wx");
    closeSync(fd);
    return () => rmSync(lock, { force: true });
  } catch {
    return null;
  }
}

async function uploadGraph(base: string, graphPath: string, ui: Ui) {
  const total = statSync(graphPath).size;
  const file = createReadStream(graphPath);
  let read = 0;
  file.on("data", (c) => {
    read += c.length;
    ui.progress("graph.json", read, total);
  });
  const res = await streamUpload(`${base}/graph`, file.pipe(createGzip({ level: 6 })), {
    "content-type": "application/json",
    "content-encoding": "gzip",
  });
  ui.endProgress();
  if (res.status < 200 || res.status >= 300) throw new CliError(`graph.json yüklenemedi: ${describe(res)}`);
}

async function uploadSource(base: string, repo: RepoInfo, ui: Ui) {
  const treeish = repo.prefix ? `HEAD:${repo.prefix.replace(/\/+$/, "")}` : "HEAD";
  const child = spawn("git", ["archive", "--format=tar.gz", treeish], {
    cwd: repo.root,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
  const exited = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  let sent = 0;
  child.stdout.on("data", (c: Buffer) => {
    sent += c.length;
    ui.progress("kaynak (git archive)", sent);
  });
  const res = await streamUpload(`${base}/source`, child.stdout, {
    "content-type": "application/gzip",
    ...(repo.head ? { "x-mindcore-commit": repo.head } : {}),
  });
  ui.endProgress();
  if (res.status < 200 || res.status >= 300) {
    child.kill();
    throw new CliError(`Kaynak arşivi yüklenemedi: ${describe(res)}`);
  }
  const code = await exited;
  if (code !== 0) throw new CliError(`git archive başarısız oldu: ${stderr.trim() || `çıkış kodu ${code}`}`);
}

function describe(res: { status: number; body: unknown }): string {
  const b = res.body as Record<string, unknown> | null;
  const msg = b && typeof b === "object" ? (b.message ?? b.error_description ?? b.error) : res.body;
  return `${typeof msg === "string" && msg ? msg : "sunucu hatası"} (${res.status})`;
}

export function summarize(v: StatusView): string {
  const parts: string[] = [];
  if (v.nodes !== undefined) parts.push(`${v.nodes} düğüm`);
  if (v.edges !== undefined) parts.push(`${v.edges} bağlantı`);
  if (v.files !== undefined) parts.push(`${v.files} dosya`);
  const extra = Object.entries(v.stats ?? {})
    .filter(([, n]) => typeof n === "number" && n > 0)
    .map(([k, n]) => `${k}: ${n as number}`);
  return [parts.join(", "), extra.length ? `(${extra.join(", ")})` : ""].filter(Boolean).join(" ");
}

async function waitForProcessing(session: Session, projectId: string, snapshotId: string | undefined, ui: Ui) {
  const deadline = Date.now() + 15 * 60_000;
  let last = "";
  while (Date.now() < deadline) {
    let view: StatusView;
    try {
      view = interpretStatus(await session.graphStatus(projectId), snapshotId);
    } catch (err) {
      if (err instanceof AuthRequired) throw err;
      ui.info("Yükleme tamamlandı; işleme sunucuda sürüyor (durum alınamadı, panelden izleyebilirsiniz).");
      return;
    }
    if (view.state === "ready") {
      ui.result(`Kod grafiği hazır${summarize(view) ? `: ${summarize(view)}` : "."}`);
      return;
    }
    if (view.state === "failed") throw new CliError(`Sunucu grafiği işleyemedi: ${view.error ?? "bilinmeyen hata"}`);
    if (view.state !== last) {
      ui.info("Sunucu işliyor…");
      last = view.state;
    }
    await sleep(2000);
  }
  ui.info("İşleme hâlâ sürüyor; sonucu panelden ya da code_graph_status ile görebilirsiniz.");
}

export async function graphPush(session: Session, opt: PushOptions, ui: Ui): Promise<void> {
  const dir = resolve(opt.dir);
  if (!existsSync(dir)) throw new CliError(`Klasör yok: ${dir}`);
  const repo = repoInfo(dir);
  if (opt.source && !repo) {
    throw new CliError("Kaynak kod git ile arşivlenir ama bu klasör bir git deposu değil. Yalnız grafik için --no-source verin.");
  }

  const release = tryPushLock(repo?.gitDir);
  if (release === null) {
    if (opt.quiet) return;
    throw new CliError("Bu depo için başka bir `mindcore graph push` sürüyor.");
  }
  try {
    const graphPath = join(dir, GRAPH_RELATIVE);
    if (opt.build) runGraphify(dir, graphPath, ui);
    if (!existsSync(graphPath)) {
      const hint = graphifyInstalled()
        ? "Önce grafiği üretin: graphify extract . --code-only  (ya da: mindcore graph push --build)"
        : GRAPHIFY_INSTALL_HINT;
      throw new CliError(`${GRAPH_RELATIVE} bulunamadı (${dir}).\n${hint}`);
    }

    const project = await resolveProjectFor(session, opt, repo, ui);
    ui.info(`Proje: ${project.slug} (${project.name})`);

    let withSource = opt.source;
    if (withSource && repo && !repo.head) {
      ui.warn("Depoda henüz commit yok; kaynak kod gönderilmeyecek, yalnız grafik yüklenecek.");
      withSource = false;
    }
    if (withSource && repo?.dirty) {
      ui.warn("Commit edilmemiş değişiklikler gönderilmez; kaynak HEAD'den alınır.");
    }

    const ticket = await session.createUpload(project.id);
    await uploadGraph(ticket.base, graphPath, ui);
    if (withSource && repo) await uploadSource(ticket.base, repo, ui);
    const { snapshotId } = await completeUpload(ticket.base);
    ui.info(withSource ? `Yüklendi (commit ${repo?.head?.slice(0, 12)}).` : "Grafik yüklendi.");
    await waitForProcessing(session, project.id, snapshotId, ui);
  } finally {
    release?.();
  }
}
