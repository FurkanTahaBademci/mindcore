/** git yardımcıları (yalnızca okuma; `git archive` akışı graph.ts'de). */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export interface RepoInfo {
  root: string;
  /** Kökten çalışma klasörüne göreli yol ("" ya da "sub/dir/"). */
  prefix: string;
  head: string | null;
  remoteUrl: string | null;
  hooksDir: string;
  gitDir: string;
  dirty: boolean;
}

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return r.stdout.trim();
}

export function gitAvailable(): boolean {
  const r = spawnSync("git", ["--version"], { encoding: "utf8", windowsHide: true });
  return !r.error && r.status === 0;
}

/** Klasör bir git deposu değilse null. */
export function repoInfo(dir: string): RepoInfo | null {
  const root = git(dir, ["rev-parse", "--show-toplevel"]);
  if (!root) return null;
  const gitDir = git(dir, ["rev-parse", "--absolute-git-dir"]) ?? resolve(root, ".git");
  // core.hooksPath dahil: git'in kancaları gerçekten aradığı klasör.
  const hooks = git(dir, ["rev-parse", "--git-path", "hooks"]) ?? resolve(gitDir, "hooks");
  return {
    root: resolve(root),
    prefix: git(dir, ["rev-parse", "--show-prefix"]) ?? "",
    head: git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    remoteUrl: git(dir, ["config", "--get", "remote.origin.url"]),
    hooksDir: resolve(dir, hooks),
    gitDir,
    dirty: (git(dir, ["status", "--porcelain", "--untracked-files=no"]) ?? "") !== "",
  };
}
