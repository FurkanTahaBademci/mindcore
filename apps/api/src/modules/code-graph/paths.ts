import { posix } from "node:path";

/**
 * Dosya yolunu depo köküne göre göreli, '/' ayraçlı hâle getirir. Sürücü harfi, baştaki '/',
 * './' ve '..' bölümleri atılır. Mutlak yolun ev dizini kısmı (/home/<kullanıcı>/,
 * C:/Users/<kullanıcı>/ …) kırpılır ki kullanıcı adı gibi yerel bilgi saklanmasın; kalan ortak
 * önek ingest sonunda ayrıca kırpılır (commonDirPrefix).
 */
export function normalizeRepoPath(raw: string): { path: string; absolute: boolean } {
  let p = raw.replace(/\\/g, "/").replace(/\u0000/g, "").trim();
  let absolute = false;
  if (/^[A-Za-z]:\//.test(p)) {
    p = p.slice(2);
    absolute = true;
  } else if (p.startsWith("/") || p.startsWith("~")) absolute = true;
  if (p.startsWith("~")) p = p.replace(/^~[^/]*/, "");
  if (absolute) {
    p = p.replace(/^\/+(?:home|Users|users|root)\/(?:[^/]+\/)?/i, "/").replace(/^\/+(?:mnt|private|var|tmp)\/[^/]+\//, "/");
  }
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return { path: parts.join("/"), absolute };
}

/** İki dizin önekinin ortak kısmı ('/' ile biten ya da boş). */
export function commonDirPrefix(a: string | null, path: string): string {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  if (a === null) return dir;
  let i = 0;
  while (i < a.length && i < dir.length && a[i] === dir[i]) i++;
  const common = a.slice(0, i);
  return common.slice(0, common.lastIndexOf("/") + 1);
}

/** Saklanmayan dosyalar: gizli anahtar ve kimlik bilgisi olabilecek adlar. */
const DENY = [
  /^\.env(\..*)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^credentials.*\.json$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /^\.pgpass$/i,
];

export function isDeniedPath(path: string): boolean {
  const base = posix.basename(path);
  return DENY.some((re) => re.test(base));
}

const LANGS: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin",
  swift: "swift", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  cs: "csharp", php: "php", scala: "scala", lua: "lua", sh: "shell", bash: "shell", ps1: "powershell",
  sql: "sql", md: "markdown", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml",
  html: "html", css: "css", scss: "scss", vue: "vue", svelte: "svelte", dart: "dart", ex: "elixir",
  exs: "elixir", erl: "erlang", hs: "haskell", ml: "ocaml", zig: "zig", r: "r", m: "objc", mm: "objc",
};

export function languageOf(path: string): string | null {
  const ext = posix.extname(path).slice(1).toLowerCase();
  return LANGS[ext] ?? null;
}

/** "L85", "L85-L90", "85", "L85:C3" → 85. */
export function parseLine(loc: unknown): number | null {
  if (typeof loc === "number" && Number.isInteger(loc) && loc > 0) return loc;
  if (typeof loc !== "string") return null;
  const m = /^L?(\d{1,9})/i.exec(loc.trim());
  return m ? Number(m[1]) : null;
}
