/**
 * `graph push` uçtan uca (sahte sunucuyla): REST 401 → MCP yedeği, gzip'li graph.json,
 * git archive akışı, commit başlığı, complete ve durum izleme.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Session } from "./api.ts";
import { graphPush } from "./graph.ts";
import type { Ui } from "./ui.ts";

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks)));
  });

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test("graph push: grafik + kaynak yüklenir, MCP yedeğiyle proje ve durum bulunur", async () => {
  const root = mkdtempSync(join(tmpdir(), "mc-push-"));
  const repo = join(root, "demo-repo");
  mkdirSync(join(repo, "graphify-out"), { recursive: true });
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "untracked.txt"), "gitmemeli\n");
  writeFileSync(join(repo, ".gitignore"), "graphify-out/\nuntracked.txt\n");
  const graph = { directed: true, graph: { schema_version: 1 }, nodes: [{ id: "a" }, { id: "b" }], links: [{ source: "a", target: "b" }] };
  writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify(graph));
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  const head = git(repo, "rev-parse", "HEAD");

  const PID = "11111111-1111-4111-8111-111111111111";
  const SID = "22222222-2222-4222-8222-222222222222";
  const seen: { graph?: unknown; source?: Buffer; commit?: string; completed?: boolean; auth: string[] } = { auth: [] };
  let statusCalls = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const body = await read(req);
    const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (req.headers.authorization) seen.auth.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/v1/projects" || url.pathname === `/v1/projects/${PID}/graph`) {
      return json(401, { error: "unauthorized", message: "OAuth erişim belirteci yalnızca /mcp için geçerlidir" });
    }
    if (url.pathname === "/mcp") {
      assert.equal(req.headers.authorization, "Bearer mco_test");
      const msg = JSON.parse(body.toString()) as { params: { name: string } };
      const text =
        msg.params.name === "list_projects"
          ? JSON.stringify([{ id: PID, name: "Demo", slug: "demo-repo", repoUrl: null }])
          : JSON.stringify({ latest: { id: SID, status: ++statusCalls > 1 ? "ready" : "processing", nodeCount: 2, edgeCount: 1 } });
      return json(200, { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
    }
    if (url.pathname === `/v1/projects/${PID}/graph/uploads` && req.method === "POST") {
      return json(201, { uploadUrl: "/v1/graph-uploads/tok123", expiresAt: new Date(Date.now() + 600_000).toISOString() });
    }
    if (url.pathname === "/v1/graph-uploads/tok123/graph" && req.method === "PUT") {
      assert.equal(req.headers["content-encoding"], "gzip");
      seen.graph = JSON.parse(gunzipSync(body).toString());
      return json(200, { ok: true });
    }
    if (url.pathname === "/v1/graph-uploads/tok123/source" && req.method === "PUT") {
      seen.source = gunzipSync(body);
      seen.commit = req.headers["x-mindcore-commit"] as string;
      return json(200, { ok: true });
    }
    if (url.pathname === "/v1/graph-uploads/tok123/complete" && req.method === "POST") {
      seen.completed = true;
      return json(202, { snapshotId: SID });
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  const lines: string[] = [];
  const ui: Ui = {
    quiet: false,
    interactive: false,
    info: (m) => lines.push(m),
    warn: (m) => lines.push(`W ${m}`),
    result: (m) => lines.push(`R ${m}`),
    progress: () => {},
    endProgress: () => {},
    choose: async () => 0,
  };
  try {
    const credsPath = join(root, "cfg", "credentials.json");
    const session = new Session(base, { clientId: "cid", accessToken: "mco_test", expiresAt: Date.now() + 3600_000 }, credsPath);
    await graphPush(session, { dir: repo, build: false, source: true, quiet: false }, ui);

    assert.deepEqual(seen.graph, graph);
    assert.equal(seen.commit, head);
    assert.ok(seen.completed);
    const tar = seen.source!.toString("latin1");
    assert.ok(tar.includes("src/a.ts"), "izlenen dosya arşivde olmalı");
    assert.ok(!tar.includes("untracked.txt\0"), "izlenmeyen dosya arşive girmemeli");
    assert.ok(!tar.includes("gitmemeli"));
    assert.ok(lines.some((l) => l.startsWith("R Kod grafiği hazır: 2 düğüm, 1 bağlantı")), lines.join("\n"));
    assert.ok(lines.some((l) => l.includes(`Proje: demo-repo`)));
    // Belirteç yükleme adresine gönderilmez.
    assert.ok(!seen.auth.some((a) => a.includes("graph-uploads")));
    assert.equal(basename(repo), "demo-repo");
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
