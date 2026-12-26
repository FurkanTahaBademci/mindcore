/**
 * git post-commit kancası: her commit'ten sonra `mindcore graph push --quiet` arka planda çalışır.
 * Commit'i hiçbir zaman bozmaz (çıkış kodu her zaman 0), var olan kancayı korur: MINDCORE bloğu
 * işaretlerle eklenir ve yalnızca o blok kaldırılır.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const HOOK_BEGIN = "# >>> mindcore graph push >>>";
export const HOOK_END = "# <<< mindcore graph push <<<";
const SHEBANG = "#!/bin/sh";

/** sh için tek tırnaklı, güvenli metin. */
const shQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * Kanca bloğu; çıktı .git/mindcore-push.log'a gider. `mindcore` komutu kurulu değilse kancayı kuran
 * dosya (`cliPath`, ör. indirilen mindcore.mjs) node ile çalıştırılır; o da yoksa sessizce atlar.
 */
export function hookBlock(extraArgs: string[] = [], cliPath?: string): string {
  const args = ["graph", "push", "--quiet", ...extraArgs]
    .map((a) => (/^[\w.\-]+$/.test(a) ? a : shQuote(a)))
    .join(" ");
  const run = (cmd: string) =>
    `  ( ${cmd} ${args} >"$(git rev-parse --git-dir)/mindcore-push.log" 2>&1 & ) >/dev/null 2>&1 || true`;
  const file = cliPath && shQuote(cliPath.replace(/\\/g, "/"));
  return [
    HOOK_BEGIN,
    "# MINDCORE kod grafiği: commit'ten sonra arka planda yükler, commit'i asla bozmaz.",
    "# Kaldırmak için: mindcore graph hook uninstall",
    `if command -v mindcore >/dev/null 2>&1; then`,
    run("mindcore"),
    ...(file ? [`elif [ -f ${file} ] && command -v node >/dev/null 2>&1; then`, run(`node ${file}`)] : []),
    "fi",
    HOOK_END,
  ].join("\n");
}

export const hasHookBlock = (content: string | null) => content !== null && content.includes(HOOK_BEGIN);

/** Bloğu ekler (varsa günceller). Shebang'in hemen altına koyar: mevcut betikteki `exit` onu atlatmasın. */
export function addHookBlock(existing: string | null, block = hookBlock()): string {
  const base = existing === null ? "" : removeHookBlockText(existing);
  if (!base.trim()) return `${SHEBANG}\n${block}\n`;
  const eol = base.includes("\r\n") ? "\r\n" : "\n";
  const lines = base.split(/\r?\n/);
  const blockLines = block.split("\n");
  if (lines[0]?.startsWith("#!")) {
    return [lines[0], ...blockLines, ...lines.slice(1)].join(eol);
  }
  return [SHEBANG, ...blockLines, ...lines].join(eol);
}

function removeHookBlockText(content: string): string {
  const lines = content.split(/\r?\n/);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (line.trim() === HOOK_BEGIN) {
      inside = true;
      continue;
    }
    if (inside) {
      if (line.trim() === HOOK_END) inside = false;
      continue;
    }
    out.push(line);
  }
  return out.join(eol);
}

/**
 * Bloğu kaldırır. Geriye yalnızca shebang/boşluk kalıyorsa `null` (dosya silinmeli); aksi hâlde
 * kalan içerik.
 */
export function removeHookBlock(existing: string): string | null {
  const rest = removeHookBlockText(existing);
  const meaningful = rest.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#!"));
  return meaningful.length === 0 ? null : rest;
}

export type HookResult = "installed" | "updated" | "removed" | "not-installed" | "kept-other";

export function installHook(hookPath: string, extraArgs: string[] = [], cliPath?: string): HookResult {
  const existing = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : null;
  const had = hasHookBlock(existing);
  mkdirSync(dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, addHookBlock(existing, hookBlock(extraArgs, cliPath)));
  try {
    chmodSync(hookPath, 0o755);
  } catch {
    /* Windows: git kancayı sh ile çalıştırır */
  }
  return had ? "updated" : "installed";
}

export function uninstallHook(hookPath: string): HookResult {
  if (!existsSync(hookPath)) return "not-installed";
  const existing = readFileSync(hookPath, "utf8");
  if (!hasHookBlock(existing)) return "not-installed";
  const rest = removeHookBlock(existing);
  if (rest === null) {
    rmSync(hookPath, { force: true });
    return "removed";
  }
  writeFileSync(hookPath, rest);
  return "kept-other";
}
