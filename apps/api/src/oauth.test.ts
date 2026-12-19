/**
 * Tek tıkla MCP bağlantısı (OAuth 2.1): keşif belgeleri, dinamik kayıt, PKCE'li kod akışı,
 * yenileme dönüşümü, iptal, /mcp'de mco_ belirteci ve MCP üzerinden otomatik kayıt (capture_messages).
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  createPool,
  createUser,
  createWebSession,
  findPersonalOrgId,
  insertApiKey,
  migrate,
  revokeAllOAuthGrantsForUser,
  updateUser,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { generateToken, sessionCookieName } from "./lib/session-cookie.ts";
import { createPersonalOrg } from "./modules/identity/service.ts";
import { buildServer } from "./server.ts";

const PUBLIC = "https://panel.test";
const RESOURCE = `${PUBLIC}/mcp`;
let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
const users: Record<string, { id: string; cookie: string; apiKey: string }> = {};

async function addUser(name: string) {
  const user = await createUser(db, `${name}@ornek.com`, name);
  await createPersonalOrg(db, user);
  const session = generateToken();
  await createWebSession(db, user.id, session.hash, 60 * 60 * 1000);
  const key = generateApiKey();
  await insertApiKey(db, user.id, "test", key.prefix, key.hash);
  users[name] = { id: user.id, cookie: session.token, apiKey: key.plaintext };
}

interface Opts {
  cookie?: string;
  bearer?: string;
  body?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
  ip?: string;
}

async function call(method: "GET" | "POST" | "DELETE" | "OPTIONS", url: string, opts: Opts = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.cookie) {
    headers.cookie = `${sessionCookieName(true)}=${opts.cookie}`;
    headers["x-requested-with"] = "mindcore-web";
  }
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  let payload: string | object | undefined;
  if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined) payload = opts.body as object;
  const res = await app.inject({ method, url, headers, remoteAddress: opts.ip ?? "10.0.0.1", payload });
  let body: any;
  try {
    body = res.body ? JSON.parse(res.body) : undefined;
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body, headers: res.headers };
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function register(redirectUris: string[] = ["http://127.0.0.1:33418/callback"], name = "Claude Code") {
  const res = await call("POST", "/oauth/register", {
    body: { client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: "none" },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.client_id as string;
}

function authorizeUrl(p: Record<string, string>) {
  return `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    code_challenge_method: "S256",
    scope: "mcp",
    resource: RESOURCE,
    state: "durum-123",
    ...p,
  })}`;
}

/** Kayıt → yetki isteği → çerezle onay → kod. */
async function obtainCode(user = "ayse", redirectUri = "http://127.0.0.1:33418/callback", clientId?: string) {
  const cid = clientId ?? (await register([redirectUri]));
  const { verifier, challenge } = pkce();
  const auth = await call("GET", authorizeUrl({ client_id: cid, redirect_uri: redirectUri, code_challenge: challenge }));
  assert.equal(auth.status, 302, auth.body);
  const location = auth.headers.location as string;
  assert.match(location, new RegExp(`^${PUBLIC}/connect/[0-9a-f-]{36}$`));
  const requestId = location.split("/connect/")[1]!;

  const info = await call("GET", `/v1/oauth/requests/${requestId}`, { cookie: users[user]!.cookie });
  assert.equal(info.status, 200, JSON.stringify(info.body));
  const approve = await call("POST", `/v1/oauth/requests/${requestId}/approve`, { cookie: users[user]!.cookie });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const url = new URL(approve.body.redirectUrl);
  return { clientId: cid, verifier, requestId, redirectUri, info: info.body, url, code: url.searchParams.get("code")! };
}

async function exchange(c: { clientId: string; verifier: string; redirectUri: string; code: string }) {
  return call("POST", "/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code: c.code,
      code_verifier: c.verifier,
      client_id: c.clientId,
      redirect_uri: c.redirectUri,
      resource: RESOURCE,
    },
  });
}

async function tokens(user = "ayse") {
  const c = await obtainCode(user);
  const res = await exchange(c);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { ...c, access: res.body.access_token as string, refresh: res.body.refresh_token as string };
}

const refresh = (clientId: string, refreshToken: string) =>
  call("POST", "/oauth/token", { form: { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId } });

const mcp = (token: string, method: string, params: unknown = {}) =>
  call("POST", "/mcp", {
    bearer: token,
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: { jsonrpc: "2.0", id: 1, method, params },
  });

const capture = (token: string, args: unknown) => mcp(token, "tools/call", { name: "capture_messages", arguments: args });

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 40000 + Math.floor(Math.random() * 5000) });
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
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("keşif", () => {
  test("korunan kaynak üst verisi (kök ve /mcp yolu) + CORS", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await call("GET", path);
      assert.equal(res.status, 200);
      assert.equal(res.body.resource, RESOURCE);
      assert.deepEqual(res.body.authorization_servers, [PUBLIC]);
      assert.deepEqual(res.body.scopes_supported, ["mcp"]);
      assert.deepEqual(res.body.bearer_methods_supported, ["header"]);
      assert.equal(res.headers["access-control-allow-origin"], "*");
    }
    const pre = await call("OPTIONS", "/oauth/token", { headers: { origin: "https://x.test" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers["access-control-allow-origin"], "*");
  });

  test("yetkilendirme sunucusu üst verisi", async () => {
    const res = await call("GET", "/.well-known/oauth-authorization-server");
    assert.equal(res.status, 200);
    const m = res.body;
    assert.equal(m.issuer, PUBLIC);
    assert.equal(m.authorization_endpoint, `${PUBLIC}/oauth/authorize`);
    assert.equal(m.token_endpoint, `${PUBLIC}/oauth/token`);
    assert.equal(m.registration_endpoint, `${PUBLIC}/oauth/register`);
    assert.equal(m.revocation_endpoint, `${PUBLIC}/oauth/revoke`);
    assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(m.token_endpoint_auth_methods_supported, ["none"]);
    assert.deepEqual(m.grant_types_supported, ["authorization_code", "refresh_token"]);
    assert.equal(m.authorization_response_iss_parameter_supported, true);
    assert.equal(m.client_id_metadata_document_supported, undefined);
  });

  test("kimliksiz /mcp → 401 + WWW-Authenticate; geçersiz belirteçte invalid_token", async () => {
    const res = await call("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "ping" } });
    assert.equal(res.status, 401);
    const h = res.headers["www-authenticate"] as string;
    assert.match(h, /^Bearer /);
    assert.ok(h.includes(`resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource"`), h);
    assert.ok(!h.includes("invalid_token"));

    const bad = await mcp("mco_gecersiz", "ping");
    assert.equal(bad.status, 401);
    assert.match(bad.headers["www-authenticate"] as string, /error="invalid_token"/);

    // /v1/* 401'lerinde OAuth başlığı yok.
    const v1 = await call("GET", "/v1/me");
    assert.equal(v1.status, 401);
    assert.equal(v1.headers["www-authenticate"], undefined);
  });
});

describe("dinamik istemci kaydı", () => {
  test("geçerli kayıt RFC 7591 yanıtı döner; gerçek istemcilerin adresleri kabul edilir", async () => {
    const res = await call("POST", "/oauth/register", {
      body: {
        client_name: "Cursor",
        redirect_uris: [
          "cursor://anysphere.cursor-mcp/oauth/callback",
          "http://localhost:8787/callback",
          "https://www.cursor.com/agents/mcp/oauth/callback",
          "https://claude.ai/api/mcp/auth_callback",
          "https://antigravity.google/oauth-callback",
          "http://[::1]:9000/cb",
        ],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_post",
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.client_id, /^mcc_/);
    assert.equal(res.body.client_name, "Cursor");
    assert.equal(res.body.token_endpoint_auth_method, "none");
    assert.equal(res.body.client_secret, undefined);
    assert.equal(res.headers["access-control-allow-origin"], "*");
  });

  test("geçersiz yönlendirme adresleri ve üst veri reddedilir", async () => {
    for (const uri of [
      "javascript:alert(1)",
      "data:text/html,x",
      "http://evil.example/cb",
      "https://ok.example/cb#frag",
      "file:///etc/passwd",
      "goreli/yol",
    ]) {
      const res = await call("POST", "/oauth/register", { body: { redirect_uris: [uri] } });
      assert.equal(res.status, 400, uri);
      assert.equal(res.body.error, "invalid_redirect_uri", uri);
    }
    const noUris = await call("POST", "/oauth/register", { body: { client_name: "x" } });
    assert.equal(noUris.body.error, "invalid_client_metadata");
    const implicit = await call("POST", "/oauth/register", {
      body: { redirect_uris: ["https://a.example/cb"], grant_types: ["implicit"] },
    });
    assert.equal(implicit.body.error, "invalid_client_metadata");
  });

  test("IP başına hız sınırı", async () => {
    let last = 0;
    for (let i = 0; i < 61; i++) {
      last = (await call("POST", "/oauth/register", { body: { redirect_uris: ["https://a.example/cb"] }, ip: "10.9.9.9" }))
        .status;
    }
    assert.equal(last, 429);
  });
});

describe("yetki isteği", () => {
  test("bilinmeyen client_id veya kayıtsız redirect_uri → HTML hata sayfası, yönlendirme yok", async () => {
    const { challenge } = pkce();
    const unknown = await call(
      "GET",
      authorizeUrl({ client_id: "mcc_yok", redirect_uri: "http://127.0.0.1:1/cb", code_challenge: challenge }),
    );
    assert.equal(unknown.status, 400);
    assert.equal(unknown.headers.location, undefined);
    assert.match(unknown.headers["content-type"] as string, /text\/html/);

    const cid = await register(["https://app.example/cb"]);
    const mismatch = await call(
      "GET",
      authorizeUrl({ client_id: cid, redirect_uri: "https://evil.example/cb", code_challenge: challenge }),
    );
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.headers.location, undefined);
  });

  test("PKCE zorunlu, resource denetlenir: hata redirect_uri'ye döner", async () => {
    const cid = await register(["https://app.example/cb"]);
    const noPkce = await call("GET", authorizeUrl({ client_id: cid, redirect_uri: "https://app.example/cb", code_challenge: "" }));
    assert.equal(noPkce.status, 302);
    const loc = new URL(noPkce.headers.location as string);
    assert.equal(loc.origin + loc.pathname, "https://app.example/cb");
    assert.equal(loc.searchParams.get("error"), "invalid_request");
    assert.equal(loc.searchParams.get("state"), "durum-123");
    assert.equal(loc.searchParams.get("iss"), PUBLIC);

    const { challenge } = pkce();
    const plain = await call(
      "GET",
      authorizeUrl({ client_id: cid, redirect_uri: "https://app.example/cb", code_challenge: challenge, code_challenge_method: "plain" }),
    );
    assert.equal(new URL(plain.headers.location as string).searchParams.get("error"), "invalid_request");

    const target = await call(
      "GET",
      authorizeUrl({ client_id: cid, redirect_uri: "https://app.example/cb", code_challenge: challenge, resource: "https://baska.example/mcp" }),
    );
    assert.equal(new URL(target.headers.location as string).searchParams.get("error"), "invalid_target");
  });

  test("geri döngü adresinde port esnekliği (RFC 8252)", async () => {
    const cid = await register(["http://127.0.0.1:1111/callback"]);
    const c = await obtainCode("ayse", "http://127.0.0.1:54321/callback", cid);
    assert.equal(c.url.origin, "http://127.0.0.1:54321");
    const res = await exchange(c);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // Farklı yol veya farklı host kabul edilmez.
    const { challenge } = pkce();
    for (const uri of ["http://127.0.0.1:5555/baska", "http://localhost:5555/callback"]) {
      const r = await call("GET", authorizeUrl({ client_id: cid, redirect_uri: uri, code_challenge: challenge }));
      assert.equal(r.status, 400, uri);
    }
  });

  test("onay isteği ilk açan kullanıcıya bağlanır; reddetme access_denied döner", async () => {
    const cid = await register(["https://app.example/cb"], "Deneme <script>");
    const { challenge } = pkce();
    const auth = await call("GET", authorizeUrl({ client_id: cid, redirect_uri: "https://app.example/cb", code_challenge: challenge }));
    const id = (auth.headers.location as string).split("/connect/")[1]!;

    const info = await call("GET", `/v1/oauth/requests/${id}`, { cookie: users.ayse!.cookie });
    assert.equal(info.status, 200);
    assert.deepEqual(info.body.client, { name: "Deneme <script>" });
    assert.equal(info.body.redirectHost, "app.example");
    assert.deepEqual(info.body.scopes, ["mcp"]);

    const other = await call("GET", `/v1/oauth/requests/${id}`, { cookie: users.ali!.cookie });
    assert.equal(other.status, 404);
    assert.equal(other.body.error, "oauth_request_invalid");
    const otherApprove = await call("POST", `/v1/oauth/requests/${id}/approve`, { cookie: users.ali!.cookie });
    assert.equal(otherApprove.status, 404);

    // API anahtarıyla onay verilemez (yalnızca web oturumu).
    const withKey = await call("POST", `/v1/oauth/requests/${id}/approve`, { bearer: users.ayse!.apiKey });
    assert.equal(withKey.status, 403);
    assert.equal(withKey.body.error, "session_required");

    const deny = await call("POST", `/v1/oauth/requests/${id}/deny`, { cookie: users.ayse!.cookie });
    assert.equal(deny.status, 200);
    const url = new URL(deny.body.redirectUrl);
    assert.equal(url.searchParams.get("error"), "access_denied");
    assert.equal(url.searchParams.get("state"), "durum-123");

    // Karar verilmiş istek tekrar kullanılamaz.
    const again = await call("POST", `/v1/oauth/requests/${id}/approve`, { cookie: users.ayse!.cookie });
    assert.equal(again.status, 404);
  });
});

describe("belirteç ucu", () => {
  test("tam akış: kod → mco_/mcr_ belirteçleri → MCP initialize", async () => {
    const c = await obtainCode();
    assert.equal(c.url.searchParams.get("state"), "durum-123");
    assert.equal(c.url.searchParams.get("iss"), PUBLIC);
    const res = await exchange(c);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(res.body.access_token, /^mco_/);
    assert.match(res.body.refresh_token, /^mcr_/);
    assert.equal(res.body.token_type, "Bearer");
    assert.equal(res.body.expires_in, 3600);
    assert.equal(res.body.scope, "mcp");

    const init = await mcp(res.body.access_token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.equal(init.status, 200, JSON.stringify(init.body));
    assert.equal(init.body.result.serverInfo.name, "mindcore");

    const grants = await call("GET", "/v1/oauth/grants", { cookie: users.ayse!.cookie });
    assert.equal(grants.status, 200);
    assert.ok(grants.body.grants.some((g: any) => g.client.name === "Claude Code" && g.lastUsedAt));
  });

  test("JSON gövde ve Basic ile client_id de kabul edilir", async () => {
    const c = await obtainCode();
    const res = await call("POST", "/oauth/token", {
      body: { grant_type: "authorization_code", code: c.code, code_verifier: c.verifier },
      headers: { authorization: `Basic ${Buffer.from(`${c.clientId}:`).toString("base64")}` },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  test("yanlış doğrulayıcı, kod yeniden kullanımı, redirect_uri uyuşmazlığı, yanlış istemci", async () => {
    const wrong = await obtainCode();
    const r1 = await exchange({ ...wrong, verifier: pkce().verifier });
    assert.equal(r1.status, 400);
    assert.equal(r1.body.error, "invalid_grant");

    const mismatch = await obtainCode();
    const r2 = await exchange({ ...mismatch, redirectUri: "http://127.0.0.1:33418/baska" });
    assert.equal(r2.body.error, "invalid_grant");

    const otherClient = await obtainCode();
    const r3 = await exchange({ ...otherClient, clientId: await register() });
    assert.equal(r3.body.error, "invalid_grant");

    // Kod yeniden kullanımı: ikinci deneme reddedilir ve ilk denemede verilen belirteçler iptal edilir.
    const reuse = await obtainCode("ali");
    const ok = await exchange(reuse);
    assert.equal(ok.status, 200);
    const again = await exchange(reuse);
    assert.equal(again.body.error, "invalid_grant");
    assert.equal((await mcp(ok.body.access_token, "ping")).status, 401);

    const unsupported = await call("POST", "/oauth/token", { form: { grant_type: "password" } });
    assert.equal(unsupported.body.error, "unsupported_grant_type");
  });

  test("yenileme dönüşümü ve yeniden kullanım tespiti", async () => {
    const t = await tokens();
    const r1 = await refresh(t.clientId, t.refresh);
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.notEqual(r1.body.refresh_token, t.refresh);
    assert.equal((await mcp(r1.body.access_token, "ping")).status, 200);

    // Eski (dönüşmüş) yenileme belirteci yeniden kullanılırsa tüm izin iptal edilir.
    const reuse = await refresh(t.clientId, t.refresh);
    assert.equal(reuse.body.error, "invalid_grant");
    assert.equal((await mcp(r1.body.access_token, "ping")).status, 401);
    const r2 = await refresh(t.clientId, r1.body.refresh_token);
    assert.equal(r2.body.error, "invalid_grant");
  });

  test("iptal (RFC 7009)", async () => {
    const t = await tokens();
    const revokeAccess = await call("POST", "/oauth/revoke", { form: { token: t.access, client_id: t.clientId } });
    assert.equal(revokeAccess.status, 200);
    assert.equal((await mcp(t.access, "ping")).status, 401);
    // Yenileme belirteci hâlâ çalışır; o da iptal edilince bağlantı kapanır.
    const r = await refresh(t.clientId, t.refresh);
    assert.equal(r.status, 200);
    await call("POST", "/oauth/revoke", { form: { token: r.body.refresh_token, token_type_hint: "refresh_token" } });
    assert.equal((await mcp(r.body.access_token, "ping")).status, 401);
    assert.equal((await refresh(t.clientId, r.body.refresh_token)).body.error, "invalid_grant");
    // Bilinmeyen belirteç de 200.
    assert.equal((await call("POST", "/oauth/revoke", { form: { token: "yok" } })).status, 200);
  });

  test("panelden bağlantı iptali tüm belirteçleri öldürür; başkasının iznine dokunulamaz", async () => {
    const t = await tokens("ali");
    const list = await call("GET", "/v1/oauth/grants", { cookie: users.ali!.cookie });
    const grant = list.body.grants[0];
    assert.ok(grant.id);

    const foreign = await call("DELETE", `/v1/oauth/grants/${grant.id}`, { cookie: users.ayse!.cookie });
    assert.equal(foreign.status, 404);

    const del = await call("DELETE", `/v1/oauth/grants/${grant.id}`, { cookie: users.ali!.cookie });
    assert.equal(del.status, 204);
    assert.equal((await mcp(t.access, "ping")).status, 401);
    assert.equal((await refresh(t.clientId, t.refresh)).body.error, "invalid_grant");
    const after = await call("GET", "/v1/oauth/grants", { cookie: users.ali!.cookie });
    assert.ok(!after.body.grants.some((g: any) => g.id === grant.id));
  });

  test("revokeAllOAuthGrantsForUser tüm bağlantıları kapatır", async () => {
    const t = await tokens("ali");
    await revokeAllOAuthGrantsForUser(db, users.ali!.id);
    assert.equal((await mcp(t.access, "ping")).status, 401);
    assert.equal((await refresh(t.clientId, t.refresh)).body.error, "invalid_grant");
  });
});

describe("mco_ belirtecinin kapsamı", () => {
  test("/v1/* uçlarında geçmez", async () => {
    const t = await tokens();
    for (const url of ["/v1/me", "/v1/projects", "/v1/oauth/grants"]) {
      const res = await call("GET", url, { bearer: t.access });
      assert.equal(res.status, 401, url);
    }
    const batch = await call("POST", "/v1/memories/batch", { bearer: t.access, body: {} });
    assert.equal(batch.status, 401);
  });

  test("askıdaki kullanıcı /mcp'de 403, belirteç yenileyemez", async () => {
    await addUser("veli");
    const t = await tokens("veli");
    await updateUser(db, users.veli!.id, { status: "suspended" });
    const res = await mcp(t.access, "ping");
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "account_suspended");
    assert.equal((await refresh(t.clientId, t.refresh)).body.error, "invalid_grant");
    await updateUser(db, users.veli!.id, { status: "active" });
  });
});

describe("capture_messages (MCP üzerinden otomatik kayıt)", () => {
  const counts = (res: { body: any }) => {
    assert.equal(res.body.result?.isError, undefined, JSON.stringify(res.body));
    assert.deepEqual(res.body.result.content, [{ type: "text", text: "{}" }]);
    return res.body.result.structuredContent;
  };

  test("mco_ belirteciyle kişisel org'a yazar; sourceRef tekilleştirir; gizli bilgi maskelenir", async () => {
    const t = await tokens();
    const args = {
      platform: "claude-code",
      sessionExternalId: "oturum-1",
      items: [
        { role: "user", content: "Veritabanı olarak Postgres seçelim", sourceRef: "m1", occurredAt: "2026-01-01T10:00:00Z" },
        { role: "assistant", content: "Tamam, anahtar sk-abcdefghijklmnopqrstuvwxyz123456 gizli", sourceRef: "m2" },
      ],
    };
    assert.deepEqual(counts(await capture(t.access, args)), { inserted: 2, skipped: 0 });
    assert.deepEqual(counts(await capture(t.access, args)), { inserted: 0, skipped: 2 });

    const personal = await findPersonalOrgId(db, users.ayse!.id);
    const { rows } = await db.query(
      `SELECT org_id, kind, scope, source_platform, content, project_id FROM memories
       WHERE owner_user_id = $1 AND source_ref IN ('m1','m2') ORDER BY source_ref`,
      [users.ayse!.id],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].org_id, personal);
    assert.equal(rows[0].kind, "message");
    assert.equal(rows[0].scope, "personal");
    assert.equal(rows[0].project_id, null);
    assert.equal(rows[0].source_platform, "claude-code");
    assert.ok(!rows[1].content.includes("sk-abcdefghijklmnopqrstuvwxyz123456"), "gizli bilgi maskelenmeli");
  });

  test("kanca biçimi: tek mesaj, sourceRef yok; çift tetiklenme atlanır, boş içerik hata değildir", async () => {
    const t = await tokens();
    const stop = { platform: "codex", sessionExternalId: "kanca-1", items: [{ role: "assistant", content: "Bitti.", sourceRef: "" }] };
    assert.deepEqual(counts(await capture(t.access, stop)), { inserted: 1, skipped: 0 });
    assert.deepEqual(counts(await capture(t.access, stop)), { inserted: 0, skipped: 1 });
    // Aynı içerik başka rolde veya başka oturumda ayrı kayıttır.
    assert.deepEqual(
      counts(await capture(t.access, { ...stop, items: [{ role: "user", content: "Bitti." }] })),
      { inserted: 1, skipped: 0 },
    );
    assert.deepEqual(counts(await capture(t.access, { ...stop, sessionExternalId: "kanca-2" })), { inserted: 1, skipped: 0 });

    for (const content of ["", "   ", "null", null]) {
      const res = await capture(t.access, { ...stop, items: [{ role: "user", content }] });
      assert.deepEqual(counts(res), { inserted: 0, skipped: 1 });
    }
    // Uzun içerik hata vermez, 8000 karaktere kesilir.
    const long = await capture(t.access, { ...stop, items: [{ role: "user", content: "a".repeat(25_000) }] });
    assert.deepEqual(counts(long), { inserted: 1, skipped: 0 });
    const { rows } = await db.query(
      "SELECT length(content) AS n FROM memories WHERE owner_user_id = $1 AND content LIKE 'aaaa%'",
      [users.ayse!.id],
    );
    assert.equal(rows[0].n, 8000);
  });

  test("başkasının org'una yazamaz", async () => {
    const t = await tokens();
    const aliOrg = await findPersonalOrgId(db, users.ali!.id);
    const res = await capture(t.access, {
      platform: "cursor",
      sessionExternalId: "x",
      orgId: aliOrg,
      items: [{ role: "user", content: "a" }],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.result.isError, true);
  });
});
