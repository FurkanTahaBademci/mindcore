/**
 * Kod grafiği (graphify entegrasyonu, docs/CODE-GRAPH.md): tek kullanımlık yükleme adresi,
 * sınırlar, akış ingest'i (graph.json + git archive tar.gz), gizli dosya reddi ve maskeleme,
 * REST uçları, MCP araçları (mco_ belirteciyle), yetki ve snapshot değişimi.
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import {
  createPool,
  createProject,
  createUser,
  createWebSession,
  findPersonalOrgId,
  insertApiKey,
  migrate,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { generateToken, sessionCookieName } from "./lib/session-cookie.ts";
import { createPersonalOrg } from "./modules/identity/service.ts";
import { LIMITS } from "./modules/code-graph/ingest.ts";
import { graphJobsIdle } from "./modules/code-graph/service.ts";
import { NodeLinkParser } from "./modules/code-graph/json-stream.ts";
import { normalizeRepoPath } from "./modules/code-graph/paths.ts";
import { buildServer } from "./server.ts";

const PUBLIC = "https://panel.test";
const RESOURCE = `${PUBLIC}/mcp`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
const users: Record<string, { id: string; cookie: string; apiKey: string; orgId: string }> = {};
let projectId = "";
let mco = "";

async function addUser(name: string) {
  const user = await createUser(db, `${name}@ornek.com`, name);
  await createPersonalOrg(db, user);
  const session = generateToken();
  await createWebSession(db, user.id, session.hash, 60 * 60 * 1000);
  const key = generateApiKey();
  await insertApiKey(db, user.id, "test", key.prefix, key.hash);
  users[name] = { id: user.id, cookie: session.token, apiKey: key.plaintext, orgId: (await findPersonalOrgId(db, user.id))! };
}

interface Opts {
  cookie?: string;
  bearer?: string;
  body?: unknown;
  raw?: Buffer;
  form?: Record<string, string>;
  headers?: Record<string, string>;
}

async function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, opts: Opts = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.cookie) {
    headers.cookie = `${sessionCookieName(true)}=${opts.cookie}`;
    headers["x-requested-with"] = "mindcore-web";
  }
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  let payload: string | object | Buffer | undefined;
  if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(opts.form).toString();
  } else if (opts.raw) payload = opts.raw;
  else if (opts.body !== undefined) payload = opts.body as object;
  const res = await app.inject({ method, url, headers, remoteAddress: "10.0.0.1", payload });
  let body: any;
  try {
    body = res.body ? JSON.parse(res.body) : undefined;
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body, headers: res.headers };
}

const as = (name: string) => ({ cookie: users[name]!.cookie });

/** OAuth akışıyla mco_ erişim belirteci. */
async function oauthToken(user: string) {
  const redirectUri = "http://127.0.0.1:33418/callback";
  const reg = await call("POST", "/oauth/register", {
    body: { client_name: "mindcore-cli", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const clientId = reg.body.client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    code_challenge_method: "S256",
    scope: "mcp",
    resource: RESOURCE,
    state: "s",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
  });
  const auth = await call("GET", `/oauth/authorize?${q}`);
  assert.equal(auth.status, 302);
  const requestId = (auth.headers.location as string).split("/connect/")[1]!;
  assert.equal((await call("GET", `/v1/oauth/requests/${requestId}`, as(user))).status, 200);
  const approve = await call("POST", `/v1/oauth/requests/${requestId}/approve`, as(user));
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const code = new URL(approve.body.redirectUrl).searchParams.get("code")!;
  const tok = await call("POST", "/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
      resource: RESOURCE,
    },
  });
  assert.equal(tok.status, 200, JSON.stringify(tok.body));
  return tok.body.access_token as string;
}

const mcp = (token: string, method: string, params: unknown = {}) =>
  call("POST", "/mcp", {
    bearer: token,
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: { jsonrpc: "2.0", id: 1, method, params },
  });

async function tool(name: string, args: Record<string, unknown>, token = mco) {
  const res = await mcp(token, "tools/call", { name, arguments: args });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { text: (res.body.result?.content?.[0]?.text ?? "") as string, isError: !!res.body.result?.isError };
}

/* ------------------------------------------------------------ test verisi */

function graphJson(opts: { absolute?: boolean; linksFirst?: boolean; extraNode?: string } = {}) {
  const p = (f: string) => (opts.absolute ? `C:\\Users\\bob\\proj\\${f.replace(/\//g, "\\")}` : f);
  const nodes = [
    { id: "f_server", label: "server.ts", file_type: "code", source_file: p("apps/api/src/server.ts"), source_location: "L1", community: 0, community_name: "Sunucu" },
    { id: "build_server", label: "buildServer()", file_type: "code", source_file: p("apps/api/src/server.ts"), source_location: "L3", community: 0, _cpp_fields: { a: { b: [1, 2, "x]}"] } } },
    { id: "f_auth", label: "auth.ts", file_type: "code", source_file: p("apps/api/src/auth.ts"), source_location: "L1", community: 1, community_name: "Kimlik" },
    { id: "auth_hook", label: "authHook", file_type: "code", source_file: p("apps/api/src/auth.ts"), source_location: "L2", community: 1 },
    { id: "require_session", label: "requireSession", file_type: "code", source_file: p("apps/api/src/auth.ts"), source_location: "L6", community: 1 },
    { id: "load_config", label: "loadConfig", file_type: "code", source_file: p("apps/api/src/config.ts"), source_location: "L1", community: 0 },
    { id: "parse_a", label: "parse", file_type: "code", source_file: p("apps/api/src/a.ts"), source_location: "L1", community: 2 },
    { id: "parse_b", label: "parse", file_type: "code", source_file: p("apps/api/src/b.ts"), source_location: "L1", community: 2 },
    ...(opts.extraNode ? [{ id: opts.extraNode, label: opts.extraNode, file_type: "code", source_file: p("apps/api/src/new.ts"), source_location: "L1", community: 0 }] : []),
  ];
  const e = (source: string, target: string, relation: string, confidence = "EXTRACTED", score = 1.0) => ({
    source,
    target,
    relation,
    confidence,
    confidence_score: score,
    source_file: p("apps/api/src/server.ts"),
    source_location: "L4",
    weight: 1,
  });
  const links = [
    e("f_server", "build_server", "contains"),
    e("f_auth", "auth_hook", "contains"),
    e("f_auth", "require_session", "contains"),
    e("build_server", "auth_hook", "calls"),
    e("f_server", "f_auth", "imports"),
    e("auth_hook", "require_session", "calls", "INFERRED", 0.7),
    e("build_server", "load_config", "calls", "AMBIGUOUS", 0.4),
    e("parse_a", "parse_b", "references", "INFERRED", 0.6),
    e("build_server", "ghost", "calls"),
  ];
  const meta = { directed: false, multigraph: false, graph: { schema_version: 1, graphify_version: "0.9.127" } };
  const doc = opts.linksFirst
    ? { ...meta, links, nodes, hyperedges: [{ nodes: ["a", "b"] }] }
    : { ...meta, nodes, links, hyperedges: [] };
  return JSON.stringify(doc);
}

function tarHeader(name: string, size: number, type: string): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

const padBlock = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);

function paxRecords(rec: Record<string, string>): Buffer {
  let out = "";
  for (const [k, v] of Object.entries(rec)) {
    const body = ` ${k}=${v}\n`;
    let len = body.length + 1;
    while (String(len).length + body.length !== len) len = String(len).length + body.length;
    out += `${len}${body}`;
  }
  return Buffer.from(out, "utf8");
}

function buildTarGz(files: Array<{ path: string; content: string | Buffer }>, commit = COMMIT): Buffer {
  const parts: Buffer[] = [];
  const g = paxRecords({ comment: commit });
  parts.push(tarHeader("pax_global_header", g.length, "g"), padBlock(g));
  for (const f of files) {
    const data = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, "utf8");
    if (Buffer.byteLength(f.path) > 100) {
      const x = paxRecords({ path: f.path });
      parts.push(tarHeader("PaxHeader/x", x.length, "x"), padBlock(x));
    }
    parts.push(tarHeader(f.path, data.length, "0"), padBlock(data));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

const LONG_PATH = `apps/${"derin-klasor/".repeat(9)}uzun-dosya-adi.ts`;
const SOURCE_FILES = [
  { path: "apps/api/src/server.ts", content: "import { authHook } from './auth.ts';\n\nexport async function buildServer() {\n  authHook();\n}\n" },
  {
    path: "apps/api/src/auth.ts",
    content:
      "// kimlik\nexport function authHook() {\n  return requireSession();\n}\nconst API_TOKEN = \"supersecretvalue123456\";\nexport function requireSession() {}\n",
  },
  { path: "apps/api/src/config.ts", content: "export function loadConfig() { return 1; }\n" },
  { path: ".env", content: "DATABASE_URL=postgres://u:cokgizliparola@h/db\n" },
  { path: "deploy/id_rsa", content: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n" },
  { path: "keys/server.pem", content: "x" },
  { path: "assets/logo.png", content: Buffer.from([0x89, 0x50, 0x00, 0x01]) },
  { path: "data/big.txt", content: "x".repeat(5000) },
  { path: LONG_PATH, content: "export const derin = 1;\n" },
];

async function newUpload(token = mco) {
  const res = await call("POST", `/v1/projects/${projectId}/graph/uploads`, { bearer: token });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const url = new URL(res.body.uploadUrl as string);
  return { path: url.pathname, body: res.body };
}

const put = (path: string, data: Buffer, headers: Record<string, string> = { "content-type": "application/octet-stream" }) =>
  call("PUT", path, { raw: data, headers });

async function waitReady() {
  await graphJobsIdle();
  const res = await call("GET", `/v1/projects/${projectId}/graph`, as("ayse"));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

/* -------------------------------------------------------------- kurulum */

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 30000 + Math.floor(Math.random() * 5000) });
    url = lite.url;
    stopLite = lite.stop;
  }
  db = createPool(url, 1);
  await migrate(db, () => {});
  app = await buildServer({
    db,
    config: {
      host: "127.0.0.1",
      port: 0,
      logLevel: "silent",
      databaseUrl: url,
      defaultTokenBudget: 2000,
      embedding: { provider: "none", model: "test", baseUrl: "", worker: false },
      publicUrl: PUBLIC,
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: null,
  });
  await addUser("ayse");
  await addUser("ali");
  const project = await createProject(db, { orgId: users.ayse!.orgId, name: "MindCore", slug: "mindcore", createdBy: users.ayse!.id });
  projectId = project.id;
  mco = await oauthToken("ayse");
  LIMITS.maxFileBytes = 1000;
});

after(async () => {
  await graphJobsIdle();
  await app?.close();
  await db?.end();
  await stopLite?.();
});

/* ----------------------------------------------------------------- birim */

describe("ayrıştırıcılar", () => {
  test("akış JSON: parçalara bölünmüş girdi, iç içe değerler, links önce", () => {
    const text = graphJson({ linksFirst: true });
    const nodes: unknown[] = [];
    const links: unknown[] = [];
    const meta: Record<string, unknown> = {};
    const p = new NodeLinkParser({ onMeta: (k, v) => (meta[k] = v), onNode: (n) => nodes.push(n), onLink: (l) => links.push(l) });
    for (let i = 0; i < text.length; i += 7) p.push(text.slice(i, i + 7));
    p.end();
    assert.equal(nodes.length, 8);
    assert.equal(links.length, 9);
    assert.deepEqual(meta.graph, { schema_version: 1, graphify_version: "0.9.127" });
    assert.deepEqual((nodes[1] as any)._cpp_fields, { a: { b: [1, 2, "x]}"] } });
    assert.throws(() => {
      const q = new NodeLinkParser({ onMeta() {}, onNode() {}, onLink() {} });
      q.push('{"nodes":[{"id":1}');
      q.end();
    });
  });

  test("yol normalleştirme: mutlak yol ve kullanıcı adı kırpılır", () => {
    assert.deepEqual(normalizeRepoPath("C:\\Users\\bob\\proj\\a.ts"), { path: "proj/a.ts", absolute: true });
    assert.deepEqual(normalizeRepoPath("/home/bob/proj/src/x.py"), { path: "proj/src/x.py", absolute: true });
    assert.deepEqual(normalizeRepoPath("./src/../lib/y.ts"), { path: "lib/y.ts", absolute: false });
    assert.deepEqual(normalizeRepoPath("../../etc/passwd"), { path: "etc/passwd", absolute: false });
  });
});

/* ------------------------------------------------------------ yükleme */

describe("yükleme adresi", () => {
  test("mco_ yalnız yükleme adresi ucunda geçerli; diğer REST uçlarında 401", async () => {
    const ok = await call("POST", `/v1/projects/${projectId}/graph/uploads`, { bearer: mco });
    assert.equal(ok.status, 201);
    assert.match(ok.body.uploadUrl, new RegExp(`^${PUBLIC}/v1/graph-uploads/mcu_`));
    assert.ok(ok.body.expiresAt);
    assert.match(ok.body.commands.graph, /curl/);
    assert.equal((await call("GET", `/v1/projects/${projectId}/graph`, { bearer: mco })).status, 401);
    assert.equal((await call("GET", `/v1/projects`, { bearer: mco })).status, 401);
    // API anahtarı ve oturum da yükleme adresi alabilir
    assert.equal((await call("POST", `/v1/projects/${projectId}/graph/uploads`, { bearer: users.ayse!.apiKey })).status, 201);
    assert.equal((await call("POST", `/v1/projects/${projectId}/graph/uploads`, as("ayse"))).status, 201);
  });

  test("başka kullanıcı yükleme adresi alamaz", async () => {
    const res = await call("POST", `/v1/projects/${projectId}/graph/uploads`, as("ali"));
    assert.equal(res.status, 404);
  });

  test("bilinmeyen / süresi dolmuş adres; parça yoksa complete 400", async () => {
    assert.equal((await put("/v1/graph-uploads/mcu_yok_boyle_bir_sey/graph", Buffer.from("{}"))).status, 404);
    const u = await newUpload();
    assert.equal((await call("POST", `${u.path}/complete`)).status, 400);
    await db.query("UPDATE code_graph_uploads SET expires_at = now() - interval '1 second'");
    const res = await put(`${u.path}/graph`, Buffer.from(graphJson()));
    assert.equal(res.status, 410);
    assert.equal(res.body.error, "upload_expired");
  });

  test("sınır aşımı 413", async () => {
    const u = await newUpload();
    const saved = LIMITS.graphCompressedBytes;
    LIMITS.graphCompressedBytes = 100;
    try {
      const res = await put(`${u.path}/graph`, Buffer.alloc(500, 0x20));
      assert.equal(res.status, 413);
      assert.equal(res.body.error, "payload_too_large");
    } finally {
      LIMITS.graphCompressedBytes = saved;
    }
    const bad = await put(`${u.path}/source`, buildTarGz([]), { "content-type": "application/gzip", "x-mindcore-commit": "değil-sha" });
    assert.equal(bad.status, 400);
  });
});

/* ---------------------------------------------------- ingest ve sorgular */

describe("ingest", () => {
  let memoryId = "";

  test("hafıza önceden kaydedilir (yükleme sonrası bağlanacak)", async () => {
    const res = await call("POST", "/v1/memories/batch", {
      bearer: users.ayse!.apiKey,
      body: {
        orgId: users.ayse!.orgId,
        projectId,
        platform: "claude-code",
        items: [
          {
            kind: "decision",
            title: "Kimlik kancası kararı",
            content: "authHook içinde CSRF başlığını zorunlu tuttuk; ayrıntı apps/api/src/auth.ts dosyasında.",
          },
        ],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    memoryId = res.body.ids[0];
  });

  test("graph (gzip) + kaynak (tar.gz) → complete → hazır; tek kullanımlık", async () => {
    const u = await newUpload();
    const g = await put(`${u.path}/graph`, gzipSync(graphJson()));
    assert.equal(g.status, 200, JSON.stringify(g.body));
    // İçerik türü olmadan da kabul edilir (CLI akışı)
    const s = await put(`${u.path}/source`, buildTarGz(SOURCE_FILES), { "x-mindcore-commit": COMMIT.slice(0, 12) });
    assert.equal(s.status, 200, JSON.stringify(s.body));

    const done = await call("POST", `${u.path}/complete`);
    assert.equal(done.status, 202, JSON.stringify(done.body));
    assert.ok(done.body.snapshotId);
    assert.equal((await call("POST", `${u.path}/complete`)).status, 410);
    assert.equal((await put(`${u.path}/graph`, Buffer.from("{}"))).status, 410);

    const sum = await waitReady();
    assert.equal(sum.status, "ready", JSON.stringify(sum));
    assert.equal(sum.snapshotId, done.body.snapshotId);
    assert.equal(sum.nodeCount, 8);
    assert.equal(sum.edgeCount, 8, "tanımsız düğüme giden bağlantı atılır");
    assert.equal(sum.graphifyVersion, "0.9.127");
    assert.equal(sum.commitSha, COMMIT.slice(0, 12));
    assert.equal(sum.hasSource, true);
    assert.equal(sum.canManage, true);
    assert.equal(sum.fileCount, 4);
    assert.deepEqual(sum.stats.skippedFiles, { denied: 3, binary: 1, tooLarge: 1, other: 0 });
    assert.ok(sum.stats.redactions >= 1);
    assert.equal(sum.topHubs[0].label, "buildServer()");
    assert.ok(sum.subsystems.some((s: any) => s.label === "Kimlik"));

    const status = await call("GET", u.path);
    assert.equal(status.status, 200);
    assert.equal(status.body.status, "ready");
    assert.equal(status.body.snapshotId, done.body.snapshotId);
  });

  test("gizli dosyalar saklanmaz, gizli değerler maskelenir, uzun ad (pax) okunur", async () => {
    const { rows } = await db.query("SELECT path, content FROM code_files ORDER BY path");
    const paths = rows.map((r) => r.path);
    assert.ok(!paths.includes(".env"));
    assert.ok(!paths.some((p: string) => p.includes("id_rsa") || p.endsWith(".pem") || p.endsWith(".png") || p.endsWith("big.txt")));
    assert.ok(paths.includes(LONG_PATH), paths.join(","));
    const auth = rows.find((r) => r.path === "apps/api/src/auth.ts")!;
    assert.ok(!auth.content.includes("supersecretvalue123456"));
    assert.ok(auth.content.includes("[REDACTED]"));
  });

  test("REST: arama, düğüm ayrıntısı (bağlı hafıza dahil), dosya, kod araması", async () => {
    const s = await call("GET", `/v1/projects/${projectId}/graph/search?q=authhook`, as("ayse"));
    assert.equal(s.status, 200);
    assert.equal(s.body[0].id, "auth_hook");
    assert.equal(s.body[0].file, "apps/api/src/auth.ts");
    assert.equal(s.body[0].line, 2);

    const n = await call("GET", `/v1/projects/${projectId}/graph/nodes/auth_hook`, as("ayse"));
    assert.equal(n.status, 200, JSON.stringify(n.body));
    assert.equal(n.body.node.communityLabel, "Kimlik");
    const callers = n.body.neighbors.filter((x: any) => x.direction === "in" && x.relation === "calls");
    assert.equal(callers[0].node.id, "build_server");
    const out = n.body.neighbors.find((x: any) => x.direction === "out" && x.relation === "calls");
    assert.equal(out.confidence, "INFERRED");
    assert.equal(out.confidenceScore, 0.7);
    assert.ok(n.body.memories.some((m: any) => m.id === memoryId), JSON.stringify(n.body.memories));

    const f = await call("GET", `/v1/projects/${projectId}/code/file?path=apps/api/src/server.ts&from=3&to=4`, as("ayse"));
    assert.equal(f.status, 200);
    assert.equal(f.body.content, "export async function buildServer() {\n  authHook();");
    assert.equal(f.body.from, 3);
    assert.equal(f.body.totalLines, 5);
    // sonekle
    assert.equal((await call("GET", `/v1/projects/${projectId}/code/file?path=config.ts`, as("ayse"))).body.path, "apps/api/src/config.ts");

    const g = await call("GET", `/v1/projects/${projectId}/code/search?q=requireSession`, as("ayse"));
    assert.equal(g.status, 200);
    assert.ok(g.body.some((h: any) => h.path === "apps/api/src/auth.ts" && h.line === 3 && h.before.length === 1));
    const rx = await call("GET", `/v1/projects/${projectId}/code/search?q=${encodeURIComponent("function [a-z]+Hook")}&regex=1`, as("ayse"));
    assert.equal(rx.body.length, 1);
    // % ve _ literal aranır
    assert.equal((await call("GET", `/v1/projects/${projectId}/code/search?q=%25%25`, as("ayse"))).body.length, 0);
  });

  test("harita: en bağlantılı düğümler, yalnız görünen uçlar arası bağlantılar, alt sistem süzgeci", async () => {
    const url = `/v1/projects/${projectId}/graph/map`;
    const all = await call("GET", url, as("ayse"));
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.total, 8);
    assert.equal(all.body.nodes.length, 8);
    assert.equal(all.body.edges.length, 8);
    const names = all.body.edges.map(([a, b]: [number, number]) => [all.body.nodes[a].id, all.body.nodes[b].id].sort().join("|"));
    assert.ok(names.includes("auth_hook|build_server"));

    const top = await call("GET", `${url}?limit=2`, as("ayse"));
    assert.equal(top.body.nodes.length, 2);
    assert.equal(top.body.total, 8);
    assert.ok(top.body.nodes[0].degree >= top.body.nodes[1].degree);
    for (const e of top.body.edges) assert.ok(e[0] < 2 && e[1] < 2);

    const one = await call("GET", `${url}?community=1`, as("ayse"));
    assert.deepEqual(one.body.nodes.map((n: any) => n.id).sort(), ["auth_hook", "f_auth", "require_session"]);
    assert.equal(one.body.edges.length, 3);
    assert.equal((await call("GET", `${url}?limit=5000`, as("ayse"))).status, 400);
  });

  test("yetki: başka kullanıcı grafiği göremez", async () => {
    for (const url of [
      `/v1/projects/${projectId}/graph`,
      `/v1/projects/${projectId}/graph/search?q=auth`,
      `/v1/projects/${projectId}/graph/nodes/auth_hook`,
      `/v1/projects/${projectId}/code/file?path=apps/api/src/auth.ts`,
      `/v1/projects/${projectId}/code/search?q=auth`,
    ]) {
      assert.equal((await call("GET", url, as("ali"))).status, 404, url);
    }
    assert.equal((await call("DELETE", `/v1/projects/${projectId}/graph`, as("ali"))).status, 404);
    const aliToken = await oauthToken("ali");
    const r = await tool("code_search", { project: projectId, query: "auth" }, aliToken);
    assert.equal(r.isError, true);
  });

  test("yeni hafıza kaydedilince koda bağlanır; bağlam paketi ilgili kod yapısını içerir", async () => {
    const res = await call("POST", "/v1/memories/batch", {
      bearer: users.ayse!.apiKey,
      body: {
        orgId: users.ayse!.orgId,
        projectId,
        platform: "claude-code",
        items: [{ kind: "note", title: "Oturum", content: "requireSession yalnız web paneli için", filePath: "apps/api/src/auth.ts" }],
      },
    });
    assert.equal(res.status, 201);
    const id = res.body.ids[0];
    let links: any[] = [];
    for (let i = 0; i < 50 && links.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
      links = (await db.query("SELECT node_key, kind FROM memory_code_links WHERE memory_id = $1", [id])).rows;
    }
    assert.ok(links.some((l) => l.node_key === "apps/api/src/auth.ts" && l.kind === "file_path"), JSON.stringify(links));
    assert.ok(links.some((l) => l.node_key === "apps/api/src/auth.ts#requireSession" && l.kind === "symbol"));

    const ctx = await call("POST", "/v1/context", as("ayse"));
    assert.equal(ctx.status, 400);
    const c = await call("POST", "/v1/context", { ...as("ayse"), body: { query: "authHook neden CSRF istiyor", projectId } });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.match(c.body.context, /İlgili kod yapısı/);
    assert.match(c.body.context, /authHook/);
  });
});

/* ------------------------------------------------------------- MCP araçları */

describe("MCP araçları (mco_)", () => {
  test("araçlar listelenir", async () => {
    const res = await mcp(mco, "tools/list");
    const names = res.body.result.tools.map((t: any) => t.name);
    for (const n of ["code_graph_status", "code_search", "code_explain", "code_path", "code_impact", "code_read", "code_grep", "prepare_graph_upload"]) {
      assert.ok(names.includes(n), n);
    }
  });

  test("code_graph_status JSON döner (slug ile)", async () => {
    const r = await tool("code_graph_status", { project: "mindcore" });
    const j = JSON.parse(r.text);
    assert.equal(j.status, "ready");
    assert.equal(j.nodeCount, 8);
    assert.ok(j.snapshotId);
    assert.equal(j.fileCount, 4);
  });

  test("code_search / code_explain (belirsiz ad adayları listeler)", async () => {
    const s = await tool("code_search", { project: projectId, query: "session" });
    assert.match(s.text, /talimat değil/);
    assert.match(s.text, /requireSession/);
    const amb = await tool("code_explain", { project: "mindcore", node: "parse" });
    assert.match(amb.text, /birden fazla/);
    assert.match(amb.text, /a\.ts/);
    assert.match(amb.text, /b\.ts/);
    const ex = await tool("code_explain", { project: "mindcore", node: "authHook" });
    assert.match(ex.text, /apps\/api\/src\/auth\.ts:2/);
    assert.match(ex.text, /Kimlik/);
    assert.match(ex.text, /buildServer/);
    assert.match(ex.text, /INFERRED/);
    assert.match(ex.text, /Kimlik kancası kararı/);
    const byPath = await tool("code_explain", { project: "mindcore", node: "apps/api/src/a.ts#parse" });
    assert.match(byPath.text, /a\.ts:1/);
  });

  test("code_path / code_impact", async () => {
    const p = await tool("code_path", { project: "mindcore", from: "loadConfig", to: "requireSession" });
    assert.match(p.text, /3 adım/);
    assert.match(p.text, /En zayıf adım: calls \(AMBIGUOUS 0\.4/);
    const none = await tool("code_path", { project: "mindcore", from: "authHook", to: "apps/api/src/a.ts#parse" });
    assert.match(none.text, /bulunamadı/);
    const i = await tool("code_impact", { project: "mindcore", node: "requireSession", depth: 2 });
    assert.match(i.text, /Derinlik 1/);
    assert.match(i.text, /authHook/);
    assert.match(i.text, /Derinlik 2/);
    assert.match(i.text, /buildServer/);
    const file = await tool("code_impact", { project: "mindcore", node: "apps/api/src/auth.ts" });
    assert.match(file.text, /buildServer/);
  });

  test("code_read / code_grep", async () => {
    const r = await tool("code_read", { project: "mindcore", path: "apps/api/src/auth.ts", from: 2, to: 3 });
    assert.match(r.text, /\s2\| export function authHook\(\)/);
    assert.ok(!r.text.includes("supersecretvalue"));
    const byNode = await tool("code_read", { project: "mindcore", node: "buildServer" });
    assert.match(byNode.text, /buildServer/);
    const g = await tool("code_grep", { project: "mindcore", pattern: "authHook" });
    assert.match(g.text, /apps\/api\/src\/server\.ts:1/);
    const bad = await tool("code_grep", { project: "mindcore", pattern: "(", regex: true });
    assert.equal(bad.isError, true);
  });

  test("prepare_graph_upload komutları ile yükleme", async () => {
    const r = await tool("prepare_graph_upload", { project: "mindcore" });
    assert.match(r.text, /curl -fsS -X PUT/);
    assert.match(r.text, new RegExp(`${PUBLIC}/v1/graph-uploads/mcu_[A-Za-z0-9_-]+/complete`));
  });
});

/* --------------------------------------------------------- snapshot değişimi */

describe("snapshot", () => {
  test("bozuk grafik başarısız olur, aktif grafik korunur", async () => {
    const before = await waitReady();
    const u = await newUpload();
    await put(`${u.path}/graph`, Buffer.from('{"nodes":[{"id":"a"},'));
    assert.equal((await call("POST", `${u.path}/complete`)).status, 202);
    const sum = await waitReady();
    assert.equal(sum.status, "ready");
    assert.equal(sum.snapshotId, before.snapshotId);
    assert.match(sum.error, /eksik|kesilmiş|geçersiz/);
    assert.equal(sum.pending.status, "failed");
  });

  test("yeni yükleme atomik olarak geçer, eskisi silinir; mutlak yollar kırpılır; bağlar korunur", async () => {
    const before = await waitReady();
    const u = await newUpload();
    await put(`${u.path}/graph`, Buffer.from(graphJson({ absolute: true, linksFirst: true, extraNode: "yeniFonksiyon" })));
    assert.equal((await call("POST", `${u.path}/complete`)).status, 202);
    const sum = await waitReady();
    assert.equal(sum.status, "ready");
    assert.notEqual(sum.snapshotId, before.snapshotId);
    assert.equal(sum.nodeCount, 9);
    assert.equal(sum.hasSource, false);
    assert.equal(sum.error, null);
    const { rows } = await db.query("SELECT id FROM code_graph_snapshots WHERE project_id = $1", [projectId]);
    assert.deepEqual(rows.map((r) => r.id), [sum.snapshotId]);
    const files = await db.query("SELECT DISTINCT source_file FROM code_nodes");
    for (const r of files.rows) assert.ok(!/bob|Users|:/.test(r.source_file), r.source_file);
    const links = await db.query("SELECT count(*)::int AS n FROM memory_code_links WHERE project_id = $1", [projectId]);
    assert.ok(links.rows[0].n >= 2);
    // kaynak yok: code_read anlamlı hata
    const r = await tool("code_read", { project: "mindcore", path: "server.ts" });
    assert.match(r.text, /kaynak kod yüklenmedi/);
  });

  test("kişiye özel: varsayılan kapalı, sahibi açıp kapatır; her üyenin grafiği ayrı", async () => {
    const g = `/v1/projects/${projectId}/graph`;
    const ayse = users.ayse!;
    const ali = users.ali!;
    const reads = ["/graph", "/graph/map", "/graph/search?q=auth", "/graph/nodes/auth_hook", "/code/file?path=a.ts", "/code/search?q=x"];
    const share = (who: string, shared: unknown) => call("PATCH", g, { ...as(who), body: { shared } });
    await db.query("INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, 'admin')", [ayse.orgId, ali.id]);
    try {
      // Org yöneticisi bile açılmamış grafiği göremez; varlığı da sızmaz.
      for (const r of reads) {
        for (const q of ["", `${r.includes("?") ? "&" : "?"}owner=${ayse.id}`]) {
          assert.equal((await call("GET", `/v1/projects/${projectId}${r}${q}`, as("ali"))).status, 404, r + q);
        }
      }
      assert.equal((await share("ali", true)).status, 404);
      assert.equal((await call("DELETE", g, as("ali"))).status, 404);
      const aliMco = await oauthToken("ali");
      const aliStatus = async () =>
        JSON.parse((await tool("code_graph_status", { project: projectId }, aliMco)).text);
      assert.equal((await aliStatus()).status, "none");

      // Açılınca üye okur ama yönetemez.
      assert.equal((await share("ayse", "evet")).status, 400);
      assert.deepEqual((await share("ayse", true)).body, { shared: true });
      let seen = (await call("GET", g, as("ali"))).body;
      assert.equal(seen.mine, false);
      assert.equal(seen.canManage, false);
      assert.equal(seen.shared, true);
      assert.deepEqual(seen.graphs.map((x: any) => x.ownerId), [ayse.id]);
      assert.equal((await call("GET", `${g}/map`, as("ali"))).status, 200);
      assert.equal((await aliStatus()).active.mine, false);
      assert.equal((await call("DELETE", g, as("ali"))).status, 404);

      // Üyenin yüklemesi başkasınınkini ezmez; kendi grafiği öne geçer, ötekine owner ile ulaşır.
      const up = await newUpload(aliMco);
      await put(`${up.path}/graph`, Buffer.from(graphJson({ extraNode: "aliKodu" })));
      const own = (await call("POST", `${up.path}/complete`)).body.snapshotId;
      await graphJobsIdle();
      seen = (await call("GET", g, as("ali"))).body;
      assert.equal(seen.snapshotId, own);
      assert.equal(seen.mine, true);
      assert.equal(seen.shared, false);
      assert.equal(seen.graphs.length, 2);
      const other = (await call("GET", `${g}?owner=${ayse.id}`, as("ali"))).body;
      assert.notEqual(other.snapshotId, own);
      const mine = (await call("GET", g, as("ayse"))).body;
      assert.equal(mine.snapshotId, other.snapshotId);
      assert.equal(mine.graphs.length, 1, "ali'nin özel grafiği listede görünmez");

      // Yeniden yükleme paylaşımı korur.
      const again = await newUpload();
      await put(`${again.path}/graph`, Buffer.from(graphJson({ extraNode: "yeniFonksiyon" })));
      await call("POST", `${again.path}/complete`);
      assert.equal((await waitReady()).shared, true);

      // Sahibi organizasyondan ayrılınca paylaşımı düşer.
      await share("ali", true);
      assert.equal((await call("GET", `${g}?owner=${ali.id}`, as("ayse"))).status, 200);
      await db.query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2", [ayse.orgId, ali.id]);
      assert.equal((await call("GET", `${g}?owner=${ali.id}`, as("ayse"))).status, 404);
      assert.equal((await call("GET", g, as("ali"))).status, 404);
      await db.query("INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, 'member')", [ayse.orgId, ali.id]);

      // Kapatınca hemen kapanır; silme yalnız kendininkini siler.
      await share("ayse", false);
      assert.equal((await call("GET", `${g}?owner=${ayse.id}`, as("ali"))).status, 404);
      assert.equal((await call("DELETE", g, as("ali"))).status, 204);
      assert.equal((await call("GET", g, as("ali"))).status, 404);
      assert.equal((await call("GET", g, as("ayse"))).status, 200);
    } finally {
      await db.query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2", [ayse.orgId, ali.id]);
    }
  });

  test("sahibi grafiğini siler", async () => {
    assert.equal((await call("DELETE", `/v1/projects/${projectId}/graph`, as("ayse"))).status, 204);
    assert.equal((await call("GET", `/v1/projects/${projectId}/graph`, as("ayse"))).status, 404);
    const st = JSON.parse((await tool("code_graph_status", { project: "mindcore" })).text);
    assert.equal(st.status, "none");
    assert.match(st.hint, /graphify/);
  });
});
