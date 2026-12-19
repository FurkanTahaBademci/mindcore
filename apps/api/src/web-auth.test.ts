/**
 * Web paneli kimliği ve yönetim uçları: giriş, oturum çerezi, CSRF, hesap durumları,
 * davet/sıfırlama bağlantıları ve platform yöneticisi korumaları (docs/WEB-API.md).
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { createPool, createUser, insertApiKey, migrate, setUserPassword, updateUser, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { hashPassword } from "./lib/passwords.ts";
import { buildServer } from "./server.ts";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;

const PASSWORD = "dogru-sifre-123";
const ids: Record<string, string> = {};
let veliKey = "";

type Method = "GET" | "POST" | "PATCH" | "DELETE";
interface Opts {
  cookie?: string;
  bearer?: string;
  csrf?: boolean;
  body?: unknown;
  ip?: string;
}

async function call(method: Method, url: string, opts: Opts = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = `mc_session=${opts.cookie}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.csrf ?? Boolean(opts.cookie)) headers["x-requested-with"] = "mindcore-web";
  const res = await app.inject({
    method,
    url,
    headers,
    remoteAddress: opts.ip ?? "10.0.0.1",
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  const setCookie = res.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return {
    status: res.statusCode,
    body: res.body ? JSON.parse(res.body) : undefined,
    setCookie: raw,
    cookie: raw?.match(/^mc_session=([^;]*)/)?.[1] || undefined,
  };
}

const login = (email: string, password = PASSWORD, ip?: string) =>
  call("POST", "/v1/auth/login", { body: { email, password }, ip });

async function loginCookie(email: string, password = PASSWORD) {
  const res = await login(email, password);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.cookie!;
}

const tokenOf = (url: string) => url.split("/invite/")[1]!;

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 50000 + Math.floor(Math.random() * 5000) });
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
      publicUrl: "http://panel.test",
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: null,
  });

  // Yönetici (şifreli) ve CLI ile açılmış gibi bir kullanıcı (şifreli + API anahtarı).
  const admin = await createUser(db, "yonetici@ornek.com", "Yönetici", { isAdmin: true });
  await setUserPassword(db, admin.id, await hashPassword(PASSWORD));
  ids.admin = admin.id;
  const veli = await createUser(db, "veli@ornek.com", "Veli");
  await setUserPassword(db, veli.id, await hashPassword(PASSWORD));
  ids.veli = veli.id;
  const key = generateApiKey();
  await insertApiKey(db, veli.id, "test", key.prefix, key.hash);
  veliKey = key.plaintext;
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("giriş ve oturum çerezi", () => {
  test("başarılı giriş çerez verir, /v1/me çerezle çalışır", async () => {
    const res = await login("Yonetici@ornek.com");
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, "yonetici@ornek.com");
    assert.equal(res.body.user.isAdmin, true);
    assert.equal(res.body.user.status, "active");
    assert.ok(res.body.user.lastLoginAt);
    assert.ok(!("passwordHash" in res.body.user) && !("password_hash" in res.body.user));
    for (const attr of ["HttpOnly", "SameSite=Strict", "Path=/", "Secure"]) assert.ok(res.setCookie!.includes(attr), attr);

    const me = await call("GET", "/v1/me", { cookie: res.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, ids.admin);
    assert.equal(me.body.user.isAdmin, true);
    assert.deepEqual(Object.keys(me.body).sort(), ["orgs", "teams", "user"]);

    // Bearer ile de aynı alanlar döner
    const byKey = await call("GET", "/v1/me", { bearer: veliKey });
    assert.equal(byKey.body.user.status, "active");
    assert.equal(byKey.body.user.isAdmin, false);
  });

  test("hatalı şifre ve olmayan e-posta aynı yanıtı alır", async () => {
    const wrong = await login("veli@ornek.com", "yanlis-sifre-999");
    const missing = await login("yok@ornek.com", "yanlis-sifre-999");
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, missing.body);
    assert.equal(wrong.body.error, "invalid_credentials");
    assert.equal(wrong.cookie, undefined);
  });

  test("hız sınırı: IP + e-posta başına 10 başarısız deneme", async () => {
    for (let i = 0; i < 10; i++) assert.equal((await login("veli@ornek.com", "yanlis", "10.9.9.9")).status, 401);
    const blocked = await login("veli@ornek.com", PASSWORD, "10.9.9.9");
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, "rate_limited");
    // Başka IP etkilenmez
    assert.equal((await login("veli@ornek.com", PASSWORD, "10.9.9.10")).status, 200);
  });

  test("çerezle GET dışı istekte CSRF başlığı zorunlu; Bearer'da aranmaz", async () => {
    const cookie = await loginCookie("veli@ornek.com");
    const noHeader = await call("POST", "/v1/orgs", { cookie, csrf: false, body: { name: "Veli A", slug: "veli-a" } });
    assert.equal(noHeader.status, 403);
    assert.equal(noHeader.body.error, "csrf");
    const ok = await call("POST", "/v1/orgs", { cookie, body: { name: "Veli A", slug: "veli-a" } });
    assert.equal(ok.status, 201);
    ids.veliOrg = ok.body.id;
    const bearer = await call("POST", "/v1/orgs", { bearer: veliKey, body: { name: "Veli B", slug: "veli-b" } });
    assert.equal(bearer.status, 201);
  });

  test("kayan süre: belirli aralıkla yenilenir ve çerez tazelenir", async () => {
    const cookie = await loginCookie("veli@ornek.com");
    assert.equal((await call("GET", "/v1/me", { cookie })).setCookie, undefined);
    await db.query("UPDATE web_sessions SET last_seen_at = now() - interval '10 minutes'");
    const res = await call("GET", "/v1/me", { cookie });
    assert.equal(res.status, 200);
    assert.equal(res.cookie, cookie);
  });

  test("çıkış oturumu iptal eder ve çerezi siler", async () => {
    const cookie = await loginCookie("veli@ornek.com");
    const out = await call("POST", "/v1/auth/logout", { cookie });
    assert.equal(out.status, 204);
    assert.ok(out.setCookie!.includes("Max-Age=0"));
    assert.equal((await call("GET", "/v1/me", { cookie })).status, 401);
    assert.equal((await call("GET", "/v1/me", { cookie: "uydurma" })).status, 401);
  });

  test("şifre değişikliği diğer oturumları kapatır", async () => {
    const a = await loginCookie("veli@ornek.com");
    const b = await loginCookie("veli@ornek.com");
    const wrong = await call("POST", "/v1/auth/password", {
      cookie: a,
      body: { currentPassword: "yanlis-sifre", newPassword: "yeni-sifre-12345" },
    });
    assert.equal(wrong.status, 400);
    const short = await call("POST", "/v1/auth/password", { cookie: a, body: { currentPassword: PASSWORD, newPassword: "kisa" } });
    assert.equal(short.status, 400);

    const ok = await call("POST", "/v1/auth/password", {
      cookie: a,
      body: { currentPassword: PASSWORD, newPassword: "yeni-sifre-12345" },
    });
    assert.equal(ok.status, 204);
    assert.equal((await call("GET", "/v1/me", { cookie: a })).status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie: b })).status, 401);
    assert.equal((await login("veli@ornek.com")).status, 401);
    assert.equal((await login("veli@ornek.com", "yeni-sifre-12345")).status, 200);
    // Geri al (sonraki testler eski şifreyi kullanır)
    await setUserPassword(db, ids.veli!, await hashPassword(PASSWORD));
  });
});

describe("yönetim uçları", () => {
  let admin = "";
  let veli = "";
  before(async () => {
    admin = await loginCookie("yonetici@ornek.com");
    veli = await loginCookie("veli@ornek.com");
  });

  test("admin olmayan 403 forbidden", async () => {
    for (const [method, url] of [
      ["GET", "/v1/admin/stats"],
      ["GET", "/v1/admin/users"],
      ["GET", "/v1/admin/invitations"],
    ] as const) {
      const res = await call(method, url, { cookie: veli });
      assert.equal(res.status, 403, url);
      assert.equal(res.body.error, "forbidden");
    }
    const inv = await call("POST", "/v1/admin/invitations", { bearer: veliKey, body: { email: "x@ornek.com" } });
    assert.equal(inv.status, 403);
    const patch = await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: veli, body: { isAdmin: true } });
    assert.equal(patch.status, 403);
  });

  test("istatistik ve kullanıcı listesi", async () => {
    const stats = await call("GET", "/v1/admin/stats", { cookie: admin });
    assert.equal(stats.status, 200);
    assert.equal(stats.body.users.admins, 1);
    assert.equal(typeof stats.body.orgs, "number");
    assert.equal(stats.body.apiKeys, 1);
    const users = await call("GET", "/v1/admin/users", { cookie: admin });
    const v = users.body.users.find((u: { id: string }) => u.id === ids.veli);
    assert.equal(v.apiKeyCount, 1);
    assert.equal(v.memoryCount, 0);
    assert.ok(!users.body.users.some((u: object) => "passwordHash" in u || "password_hash" in u));
  });

  test("davet: oluşturma, bakma, kabul, tek kullanım", async () => {
    const created = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "zeynep@ornek.com", displayName: "Zeynep" },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.match(created.body.url, /^http:\/\/panel\.test\/invite\/[A-Za-z0-9_-]{43}$/);
    assert.equal(created.body.invitation.kind, "invite");
    const token = tokenOf(created.body.url);

    // Kullanıcı hemen 'invited' olarak var; giriş yapamaz
    const users = await call("GET", "/v1/admin/users", { cookie: admin });
    assert.equal(users.body.users.find((u: { email: string }) => u.email === "zeynep@ornek.com").status, "invited");
    assert.equal((await login("zeynep@ornek.com", "herhangi-bir-sifre")).status, 401);

    const list = await call("GET", "/v1/admin/invitations", { cookie: admin });
    const pending = list.body.invitations.find((i: { email: string }) => i.email === "zeynep@ornek.com");
    assert.deepEqual(pending.invitedBy, { id: ids.admin, displayName: "Yönetici" });

    const info = await call("GET", `/v1/auth/invitations/${token}`);
    assert.equal(info.status, 200);
    assert.deepEqual(
      { email: info.body.email, displayName: info.body.displayName, kind: info.body.kind },
      { email: "zeynep@ornek.com", displayName: "Zeynep", kind: "invite" },
    );
    assert.ok(info.body.expiresAt);

    const weak = await call("POST", `/v1/auth/invitations/${token}/accept`, { body: { password: "kisa" } });
    assert.equal(weak.status, 400);

    const accepted = await call("POST", `/v1/auth/invitations/${token}/accept`, {
      body: { password: "zeynep-sifre-1", displayName: "Zeynep K." },
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.user.status, "active");
    assert.equal(accepted.body.user.displayName, "Zeynep K.");
    const me = await call("GET", "/v1/me", { cookie: accepted.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.orgs.length, 1, "kişisel org açılmalı");
    assert.equal(me.body.orgs[0].role, "owner");

    // Tek kullanımlık
    const again = await call("POST", `/v1/auth/invitations/${token}/accept`, { body: { password: "baska-sifre-12" } });
    assert.equal(again.status, 404);
    assert.equal(again.body.error, "invitation_invalid");
    assert.equal((await call("GET", `/v1/auth/invitations/${token}`)).status, 404);
    assert.equal((await login("zeynep@ornek.com", "zeynep-sifre-1")).status, 200);

    // Artık etkin → yeniden davet edilemez
    const dup = await call("POST", "/v1/admin/invitations", { cookie: admin, body: { email: "zeynep@ornek.com" } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, "conflict");
  });

  test("davet: org'a katılım, yenileme, süre dolumu ve geri alma", async () => {
    const first = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "can@ornek.com", orgId: ids.veliOrg },
    });
    const second = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "can@ornek.com", orgId: ids.veliOrg },
    });
    assert.equal(second.status, 201);
    // Yeni davet eskisini geçersiz kılar
    assert.equal((await call("GET", `/v1/auth/invitations/${tokenOf(first.body.url)}`)).status, 404);
    const accepted = await call("POST", `/v1/auth/invitations/${tokenOf(second.body.url)}/accept`, {
      body: { password: "can-sifresi-123" },
    });
    assert.equal(accepted.status, 200);
    const me = await call("GET", "/v1/me", { cookie: accepted.cookie });
    assert.deepEqual(
      me.body.orgs.map((o: { id: string; role: string }) => [o.id, o.role]),
      [[ids.veliOrg, "member"]],
    );

    // Süre dolumu
    const expiring = await call("POST", "/v1/admin/invitations", { cookie: admin, body: { email: "eski@ornek.com" } });
    await db.query("UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [
      expiring.body.invitation.id,
    ]);
    assert.equal((await call("GET", `/v1/auth/invitations/${tokenOf(expiring.body.url)}`)).status, 404);
    const late = await call("POST", `/v1/auth/invitations/${tokenOf(expiring.body.url)}/accept`, {
      body: { password: "gec-kalan-sifre" },
    });
    assert.equal(late.status, 404);

    // Geri alma
    const revoked = await call("POST", "/v1/admin/invitations", { cookie: admin, body: { email: "iptal@ornek.com" } });
    assert.equal((await call("DELETE", `/v1/admin/invitations/${revoked.body.invitation.id}`, { cookie: admin })).status, 204);
    assert.equal((await call("DELETE", `/v1/admin/invitations/${revoked.body.invitation.id}`, { cookie: admin })).status, 404);
    assert.equal((await call("GET", `/v1/auth/invitations/${tokenOf(revoked.body.url)}`)).status, 404);
    const list = await call("GET", "/v1/admin/invitations", { cookie: admin });
    assert.ok(!list.body.invitations.some((i: { email: string }) => ["iptal@ornek.com", "eski@ornek.com", "can@ornek.com"].includes(i.email)));
  });

  test("şifre sıfırlama bağlantısı: şifreyi değiştirir, eski oturumları kapatır", async () => {
    const old = await loginCookie("veli@ornek.com");
    const link = await call("POST", `/v1/admin/users/${ids.veli}/reset-link`, { cookie: admin });
    assert.equal(link.status, 201);
    assert.ok(link.body.expiresAt);
    const token = tokenOf(link.body.url);
    assert.equal((await call("GET", `/v1/auth/invitations/${token}`)).body.kind, "reset");

    const res = await call("POST", `/v1/auth/invitations/${token}/accept`, { body: { password: "sifirlanan-sifre" } });
    assert.equal(res.status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie: old })).status, 401);
    assert.equal((await call("GET", "/v1/me", { cookie: res.cookie })).status, 200);
    assert.equal((await call("POST", `/v1/auth/invitations/${token}/accept`, { body: { password: "ikinci-deneme-1" } })).status, 404);
    assert.equal((await login("veli@ornek.com", "sifirlanan-sifre")).status, 200);
    await setUserPassword(db, ids.veli!, await hashPassword(PASSWORD));
    veli = await loginCookie("veli@ornek.com");

    // Davetli kullanıcıya sıfırlama bağlantısı verilmez
    const invited = await call("GET", "/v1/admin/users", { cookie: admin });
    const pendingUser = invited.body.users.find((u: { status: string }) => u.status === "invited");
    assert.equal((await call("POST", `/v1/admin/users/${pendingUser.id}/reset-link`, { cookie: admin })).status, 409);
  });

  test("askıya alınan kullanıcı çerez, API anahtarı ve MCP ile 403 alır", async () => {
    const sus = await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { status: "suspended" } });
    assert.equal(sus.status, 200);
    assert.equal(sus.body.user.status, "suspended");

    for (const res of [
      await call("GET", "/v1/me", { cookie: veli }),
      await call("GET", "/v1/me", { bearer: veliKey }),
      await call("POST", "/mcp", { bearer: veliKey, body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } }),
      await login("veli@ornek.com"),
    ]) {
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "account_suspended");
    }
    // Yanlış şifreyle askı durumu açığa çıkmaz
    assert.equal((await login("veli@ornek.com", "yanlis-sifre-x")).status, 401);

    const back = await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { status: "active" } });
    assert.equal(back.body.user.status, "active");
    assert.equal((await call("GET", "/v1/me", { bearer: veliKey })).status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie: veli })).status, 200);
  });

  test("son admin ve kendine yönelik işlem korumaları", async () => {
    const demoteSelf = await call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: admin, body: { isAdmin: false } });
    assert.equal(demoteSelf.status, 409);
    assert.equal(demoteSelf.body.error, "last_admin");
    const suspendSelf = await call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: admin, body: { status: "suspended" } });
    assert.equal(suspendSelf.body.error, "last_admin");

    const promote = await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { isAdmin: true, displayName: "Veli Y." } });
    assert.equal(promote.status, 200);
    assert.equal(promote.body.user.isAdmin, true);
    assert.equal(promote.body.user.displayName, "Veli Y.");

    const selfAction = await call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: admin, body: { isAdmin: false } });
    assert.equal(selfAction.status, 400);
    assert.equal(selfAction.body.error, "self_action");
    assert.equal(
      (await call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: admin, body: { status: "suspended" } })).body.error,
      "self_action",
    );

    // Diğer admin geri alabilir; isim değişikliği kendine de serbest
    assert.equal((await call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: veli, body: { isAdmin: false } })).status, 200);
    assert.equal((await call("GET", "/v1/admin/stats", { cookie: admin })).status, 403);
    assert.equal((await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: veli, body: { displayName: "Veli" } })).status, 200);
    await updateUser(db, ids.admin!, { isAdmin: true });

    assert.equal(
      (await call("PATCH", "/v1/admin/users/00000000-0000-0000-0000-000000000000", { cookie: admin, body: { displayName: "x" } })).status,
      404,
    );
  });
});
