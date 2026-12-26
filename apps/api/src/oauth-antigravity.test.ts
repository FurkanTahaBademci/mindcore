/**
 * Google Antigravity ile bağlantı: belgelenen iki istemci kimliği yolu uçtan uca.
 *  - DCR: "Google Antigravity" (yerel, https://antigravity.google/oauth-callback) ve
 *    "Google Antigravity Remote" (Remote Agents, https://antigravity.google.com/oauth/callback);
 *    `resource` parametresi gönderilmez, kod kullanıcı tarafından elle yapıştırılır (https sayfa).
 *  - CIMD: client_id = https://antigravity.google/oauth/client-metadata.json (sahte alıcıyla).
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createPool, createUser, createWebSession, migrate, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateToken, sessionCookieName } from "./lib/session-cookie.ts";
import type { CimdFetchResult } from "./lib/cimd.ts";
import { createPersonalOrg } from "./modules/identity/service.ts";
import { buildServer } from "./server.ts";

const PUBLIC = "https://panel.test";
const RESOURCE = `${PUBLIC}/mcp`;
const LOCAL_CB = "https://antigravity.google/oauth-callback";
const REMOTE_CB = "https://antigravity.google.com/oauth/callback";
const AG_CIMD = "https://antigravity.google/oauth/client-metadata.json";
const AG_DOC = {
  client_id: AG_CIMD,
  client_name: "Google Antigravity",
  client_uri: "https://antigravity.google",
  logo_uri: "https://antigravity.google/assets/image/brand/antigravity-icon__full-color.png",
  redirect_uris: [LOCAL_CB],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
let cookie = "";
/** Sahte belge alıcısı: adres → yanıt. Çağrılar sayılır. */
const docs = new Map<string, CimdFetchResult>();
const fetched: string[] = [];

const json = (doc: unknown, extra: Record<string, string> = {}): CimdFetchResult => ({
  status: 200,
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(doc),
});

async function call(method: "GET" | "POST", url: string, opts: { cookie?: boolean; form?: Record<string, string>; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) {
    headers.cookie = `${sessionCookieName(true)}=${cookie}`;
    headers["x-requested-with"] = "mindcore-web";
  }
  let payload: string | object | undefined;
  if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined) payload = opts.body as object;
  const res = await app.inject({ method, url, headers, remoteAddress: "10.0.0.7", payload });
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

/** Antigravity'nin DCR isteği (client_name ve redirect_uris belgelerdeki gibi). */
async function dcr(name: string, redirect: string) {
  const res = await call("POST", "/oauth/register", {
    body: {
      client_name: name,
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.client_id as string;
}

/**
 * Yetki isteği → onay → kodun gösterileceği https sayfaya yönlendirme. `resource` yalnızca verilirse eklenir.
 */
async function authorizeAndApprove(clientId: string, redirectUri: string, resource?: string) {
  const { verifier, challenge } = pkce();
  const state = randomBytes(16).toString("hex");
  const params: Record<string, string> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  };
  if (resource) params.resource = resource;
  const auth = await call("GET", `/oauth/authorize?${new URLSearchParams(params)}`);
  assert.equal(auth.status, 302, typeof auth.body === "string" ? auth.body : JSON.stringify(auth.body));
  const requestId = (auth.headers.location as string).split("/connect/")[1]!;
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  const info = await call("GET", `/v1/oauth/requests/${requestId}`, { cookie: true });
  assert.equal(info.status, 200, JSON.stringify(info.body));
  const approve = await call("POST", `/v1/oauth/requests/${requestId}/approve`, { cookie: true });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const url = new URL(approve.body.redirectUrl);
  return { verifier, state, info: info.body, url, code: url.searchParams.get("code")! };
}

const mcpInit = (token: string) =>
  app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
    payload: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "antigravity", version: "1" } },
    },
  });

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 45000 + Math.floor(Math.random() * 4000) });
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
    cimdFetcher: async (u) => {
      fetched.push(u.toString());
      const res = docs.get(u.toString());
      if (!res) return { status: 404, headers: {}, body: "" };
      return res;
    },
  });
  const user = await createUser(db, "zeynep@ornek.com", "Zeynep");
  await createPersonalOrg(db, user);
  const session = generateToken();
  await createWebSession(db, user.id, session.hash, 60 * 60 * 1000);
  cookie = session.token;
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("keşif (Antigravity'nin okuduğu sıra)", () => {
  test("korunan kaynak → authorization_servers[0] → AS üst verisi; CIMD koşulları sağlanır", async () => {
    const prm = await call("GET", "/.well-known/oauth-protected-resource");
    assert.equal(prm.body.resource, RESOURCE);
    const as = await call("GET", "/.well-known/oauth-authorization-server");
    assert.equal(as.body.issuer, prm.body.authorization_servers[0]);
    assert.ok(as.body.issuer);
    assert.equal(as.body.client_id_metadata_document_supported, true);
    assert.deepEqual(as.body.code_challenge_methods_supported, ["S256"]);
    assert.ok(as.body.registration_endpoint, "DCR ilan edilmeye devam eder");
  });
});

describe("DCR (yerel ve Remote Agents), resource parametresi olmadan", () => {
  for (const [name, cb] of [
    ["Google Antigravity", LOCAL_CB],
    ["Google Antigravity Remote", REMOTE_CB],
  ] as const) {
    test(`${name}: kayıt → onay → elle kod → belirteç → /mcp`, async () => {
      const clientId = await dcr(name, cb);
      assert.match(clientId, /^mcc_/);
      const c = await authorizeAndApprove(clientId, cb);

      // Onay ekranı: DCR adı istemcinin beyanıdır (doğrulanmamış).
      assert.equal(c.info.client.name, name);
      assert.equal(c.info.verified, false);
      assert.equal(c.info.clientIdHost, undefined);
      assert.equal(c.info.redirectHost, new URL(cb).host);

      // Kodu gösteren https sayfası: code + state + iss.
      assert.equal(c.url.origin + c.url.pathname, cb);
      assert.ok(c.code);
      assert.equal(c.url.searchParams.get("state"), c.state);
      assert.equal(c.url.searchParams.get("iss"), PUBLIC);

      // Belirteç isteği: resource yok, redirect_uri var.
      const tok = await call("POST", "/oauth/token", {
        form: { grant_type: "authorization_code", code: c.code, code_verifier: c.verifier, client_id: clientId, redirect_uri: cb },
      });
      assert.equal(tok.status, 200, JSON.stringify(tok.body));
      assert.match(tok.body.access_token, /^mco_/);
      const init = await mcpInit(tok.body.access_token);
      assert.equal(init.statusCode, 200, init.body);

      // Yenileme de resource olmadan.
      const ref = await call("POST", "/oauth/token", {
        form: { grant_type: "refresh_token", refresh_token: tok.body.refresh_token, client_id: clientId },
      });
      assert.equal(ref.status, 200, JSON.stringify(ref.body));
      assert.notEqual(ref.body.refresh_token, tok.body.refresh_token);
    });
  }

  test("yerel istemcinin kaydı Remote geri dönüş adresiyle kullanılamaz", async () => {
    const clientId = await dcr("Google Antigravity", LOCAL_CB);
    const { challenge } = pkce();
    const res = await call(
      "GET",
      `/oauth/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REMOTE_CB,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })}`,
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.location, undefined);
  });
});

describe("Client ID Metadata Document (Antigravity ≥ 2.6.0, yerel)", () => {
  test("belge alınır, onay ekranında doğrulanmış alan adı, resource ile tam akış", async () => {
    docs.set(AG_CIMD, json(AG_DOC, { "cache-control": "max-age=3600" }));
    const c = await authorizeAndApprove(AG_CIMD, LOCAL_CB, RESOURCE);
    assert.deepEqual(c.info.client, { name: "Google Antigravity", uri: "https://antigravity.google/" });
    assert.equal(c.info.verified, true);
    assert.equal(c.info.clientIdHost, "antigravity.google");
    assert.equal(c.url.searchParams.get("iss"), PUBLIC);

    const tok = await call("POST", "/oauth/token", {
      form: {
        grant_type: "authorization_code",
        code: c.code,
        code_verifier: c.verifier,
        client_id: AG_CIMD,
        redirect_uri: LOCAL_CB,
        resource: RESOURCE,
      },
    });
    assert.equal(tok.status, 200, JSON.stringify(tok.body));
    assert.equal((await mcpInit(tok.body.access_token)).statusCode, 200);

    // İkinci bağlantı önbellekten (yeniden alım yok); aynı istemciye tek etkin izin.
    const count = () => fetched.filter((u) => u === AG_CIMD).length;
    assert.equal(count(), 1);
    const grantCount = async () => (await call("GET", "/v1/oauth/grants", { cookie: true })).body.grants.length as number;
    const g1 = await grantCount();
    const c2 = await authorizeAndApprove(AG_CIMD, LOCAL_CB, RESOURCE);
    assert.equal(count(), 1);
    const tok2 = await call("POST", "/oauth/token", {
      form: { grant_type: "authorization_code", code: c2.code, code_verifier: c2.verifier, client_id: AG_CIMD, redirect_uri: LOCAL_CB },
    });
    assert.equal(tok2.status, 200, JSON.stringify(tok2.body));
    assert.equal(await grantCount(), g1);
  });

  test("belgede olmayan redirect_uri → hata sayfası, yönlendirme yok", async () => {
    docs.set(AG_CIMD, json(AG_DOC));
    const { challenge } = pkce();
    const res = await call(
      "GET",
      `/oauth/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: AG_CIMD,
        redirect_uri: "https://evil.example.com/cb",
        code_challenge: challenge,
        code_challenge_method: "S256",
      })}`,
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.location, undefined);
  });

  for (const [label, id, res] of [
    ["client_id uyuşmazlığı", "https://uyusmaz.example.com/m.json", json({ ...AG_DOC, client_id: "https://baska.example.com/m.json" })],
    ["yönlendirme yanıtı", "https://yonlendir.example.com/m.json", { status: 302, headers: { location: "http://169.254.169.254/" }, body: "" }],
    ["büyük gövde", "https://buyuk.example.com/m.json", json({ ...AG_DOC, client_id: "https://buyuk.example.com/m.json", pad: "x".repeat(6000) })],
    ["yanlış içerik türü", "https://html.example.com/m.json", { status: 200, headers: { "content-type": "text/html" }, body: "{}" }],
    ["http şeması", "http://antigravity.google/oauth/client-metadata.json", undefined],
    ["443 dışı port", "https://antigravity.google:8443/oauth/client-metadata.json", undefined],
    ["IP adresi", "https://127.0.0.1/m.json", undefined],
  ] as const) {
    test(`reddedilir: ${label} (hata sayfası, istemci kaydı yok)`, async () => {
      if (res) docs.set(id, res as CimdFetchResult);
      const { challenge } = pkce();
      const r = await call(
        "GET",
        `/oauth/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: id,
          redirect_uri: LOCAL_CB,
          code_challenge: challenge,
          code_challenge_method: "S256",
        })}`,
      );
      assert.equal(r.status, 400, String(r.body));
      assert.equal(r.headers.location, undefined);
      const { rows } = await db.query("SELECT 1 FROM oauth_clients WHERE client_id = $1", [id]);
      assert.equal(rows.length, 0);
    });
  }

  test("VS Code: belgede device_code da var; tam akış çalışır, device_code yine verilmez", async () => {
    // 2026-12-26'da https://vscode.dev/oauth/client-metadata.json adresinden alınan belge.
    const id = "https://vscode.dev/oauth/client-metadata.json";
    const deviceCode = "urn:ietf:params:oauth:grant-type:device_code";
    docs.set(
      id,
      json(
        {
          client_name: "Visual Studio Code",
          logo_uri: "https://code.visualstudio.com/assets/branding/code-stable.png",
          grant_types: ["authorization_code", "refresh_token", deviceCode],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          application_type: "native",
          client_id: id,
          client_uri: "https://vscode.dev/product",
          redirect_uris: ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"],
        },
        { "content-type": "application/json; charset=utf-8", "cache-control": "no-store,no-cache,max-age=0" },
      ),
    );
    for (const cb of ["http://127.0.0.1:33418/", "http://127.0.0.1:51234/", "https://vscode.dev/redirect"]) {
      const c = await authorizeAndApprove(id, cb, RESOURCE);
      assert.equal(c.info.client.name, "Visual Studio Code");
      assert.equal(c.info.clientIdHost, "vscode.dev");
      const tok = await call("POST", "/oauth/token", {
        form: { grant_type: "authorization_code", code: c.code, code_verifier: c.verifier, client_id: id, redirect_uri: cb, resource: RESOURCE },
      });
      assert.equal(tok.status, 200, JSON.stringify(tok.body));
      assert.equal((await mcpInit(tok.body.access_token)).statusCode, 200);
      const ref = await call("POST", "/oauth/token", {
        form: { grant_type: "refresh_token", refresh_token: tok.body.refresh_token, client_id: id, resource: RESOURCE },
      });
      assert.equal(ref.status, 200, JSON.stringify(ref.body));
    }
    const device = await call("POST", "/oauth/token", { form: { grant_type: deviceCode, device_code: "x", client_id: id } });
    assert.equal(device.status, 400);
    assert.equal(device.body.error, "unsupported_grant_type");
  });

  test("DCR: desteklenmeyen ek izin türü kaydı engellemez, yanıtta verilmez", async () => {
    const res = await call("POST", "/oauth/register", {
      body: {
        redirect_uris: ["http://127.0.0.1:33418/"],
        grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.grant_types, ["authorization_code", "refresh_token"]);
  });

  test("DCR istemcileri (Claude Code, geri döngü) CIMD ilanından sonra da değişmeden çalışır", async () => {
    const clientId = await dcr("Claude Code", "http://127.0.0.1:33418/callback");
    const c = await authorizeAndApprove(clientId, "http://127.0.0.1:40001/callback", RESOURCE);
    assert.equal(c.info.verified, false);
  });
});
