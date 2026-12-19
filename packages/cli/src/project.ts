/**
 * Proje çözümleme (docs/CODE-GRAPH.md "CLI"): `--project` (id, slug, ad ya da git remote) ya da
 * depo bilgisi (origin adresi ↔ projenin repoUrl'i, depo klasörü adı ↔ slug/ad). Saf fonksiyonlar.
 * Eşleme kuralları MCP sunucusundaki `resolveProject` ile aynıdır.
 */

export interface ProjectRef {
  id: string;
  name: string;
  slug: string;
  orgId?: string;
  repoUrl?: string | null;
}

/** "git@github.com:Acme/Repo.git" → full "git@github.com:acme/repo", ownerRepo "acme/repo", last "repo". */
export function refKeys(ref: string): { full: string; ownerRepo: string | null; last: string } {
  const full = ref.trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "");
  const parts = full.split(/[/:]/).filter(Boolean);
  return { full, ownerRepo: parts.length >= 2 ? parts.slice(-2).join("/") : null, last: parts.at(-1) ?? full };
}

/** "My Repo_v2" → "my-repo-v2". */
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const names = (p: ProjectRef) => [p.slug.toLowerCase(), p.name.toLowerCase()];

export type Match = { kind: "found"; project: ProjectRef } | { kind: "ambiguous"; candidates: ProjectRef[] } | { kind: "none" };

function pick(list: ProjectRef[]): Match | null {
  if (list.length === 1) return { kind: "found", project: list[0]! };
  if (list.length > 1) return { kind: "ambiguous", candidates: list };
  return null;
}

/** `--project` değeri: id → slug/ad (tam) → remote sahip/repo → son parça. */
export function matchProject(projects: ProjectRef[], want: string): Match {
  const byId = projects.filter((p) => p.id === want.trim());
  const k = refKeys(want);
  return (
    pick(byId) ??
    pick(projects.filter((p) => names(p).includes(k.full))) ??
    pick(
      k.ownerRepo === null
        ? []
        : projects.filter((p) => p.repoUrl && refKeys(normalizeRemote(p.repoUrl)).ownerRepo === k.ownerRepo),
    ) ??
    pick(projects.filter((p) => names(p).includes(k.last))) ?? { kind: "none" }
  );
}

/** "https://github.com/acme/repo" ve "git@github.com:acme/repo.git" aynı sahip/repo anahtarını verir. */
export function normalizeRemote(url: string): string {
  return url.trim().replace(/^[a-z+]+:\/\/(?:[^@/]+@)?/i, "").replace(/^[^@/]+@/, "");
}

/**
 * Depodan otomatik bulma: önce origin adresi projenin repoUrl'iyle (sahip/repo), sonra depo klasörü
 * adı slug ya da adla eşleşir. Birden çok aday varsa `ambiguous`, hiç yoksa `none`.
 */
export function detectProject(projects: ProjectRef[], repo: { folderName: string; remoteUrl?: string | null }): Match {
  if (repo.remoteUrl) {
    const want = refKeys(normalizeRemote(repo.remoteUrl)).ownerRepo;
    if (want) {
      const m = pick(projects.filter((p) => p.repoUrl && refKeys(normalizeRemote(p.repoUrl)).ownerRepo === want));
      if (m) return m;
    }
  }
  const folder = repo.folderName.toLowerCase();
  const folderSlug = slugify(repo.folderName);
  return (
    pick(projects.filter((p) => p.slug.toLowerCase() === folderSlug || p.name.toLowerCase() === folder)) ?? { kind: "none" }
  );
}

export const describeProjects = (projects: ProjectRef[]) =>
  projects.length === 0 ? "(erişebildiğiniz proje yok)" : projects.map((p) => `  ${p.slug}  —  ${p.name}  (${p.id})`).join("\n");
