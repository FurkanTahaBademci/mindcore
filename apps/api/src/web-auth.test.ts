/**
 * Web paneli kimliği ve yönetim uçları: giriş, oturum çerezi, CSRF, hesap durumları,
 * davet/sıfırlama bağlantıları ve platform yöneticisi korumaları (docs/WEB-API.md).
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import {
  addOrgMember,
  createOAuthClient,
  createOrg,
  createPool,
  createUser,
  insertApiKey,
  insertOAuthToken,
  migrate,
  setUserPassword,
  updateUser,
  upsertOAuthGrant,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { hashPassword } from "./lib/passwords.ts";
import { buildServer } from "./server.ts";
import type { Config } from "./config.ts";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
let config: Config;

const PASSWORD = "dogru-sifre-123";
const ids: Record<string, string> = {};
let veliKey = "";
let adminKey = "";

/** Üretim ayarı (Secure) olduğu için çerez adı __Host- önekli. */
const COOKIE = "__Host-mc_session";
/** Hız sınırları testleri etkilemesin diye her istek varsayılan olarak farklı bir IP'den gelir. */
let ipSeq = 0;
const nextIp = () => `10.1.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`;

async function newApiKey(userId: string) {
  const key = generateApiKey();
  await insertApiKey(db, userId, "test", key.prefix, key.hash);
  return key.plaintext;
}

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
  if (opts.cookie) headers.cookie = `${COOKIE}=${opts.cookie}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.csrf ?? Boolean(opts.cookie)) headers["x-requested-with"] = "mindcore-web";
  const res = await app.inject({
    method,
    url,
    headers,
    remoteAddress: opts.ip ?? nextIp(),
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  const setCookie = res.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return {
    status: res.statusCode,
    body: res.body ? JSON.parse(res.body) : undefined,
    setCookie: raw,
    cookie: raw?.match(/^__Host-mc_session=([^;]*)/)?.[1] || undefined,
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
  config = {
    host: "127.0.0.1",
    port: 0,
    logLevel: "silent",
    databaseUrl: url,
    defaultTokenBudget: 2000,
    embedding: { provider: "none", model: "test", baseUrl: "", worker: false },
    publicUrl: "http://panel.test",
    sessionCookieSecure: true,
    trustProxy: false,
  };
  app = await buildServer({ db, config, embedder: null });

  // Yönetici (şifreli) ve CLI ile açılmış gibi bir kullanıcı (şifreli + API anahtarı).
  const admin = await createUser(db, "yonetici@ornek.com", "Yönetici", { isAdmin: true });
  await setUserPassword(db, admin.id, await hashPassword(PASSWORD));
  ids.admin = admin.id;
  const veli = await createUser(db, "veli@ornek.com", "Veli");
  await setUserPassword(db, veli.id, await hashPassword(PASSWORD));
  ids.veli = veli.id;
  veliKey = await newApiKey(veli.id);
  adminKey = await newApiKey(admin.id);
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

describe("görünen ad (PATCH /v1/me)", () => {
  let cookie = "";
  const rename = (displayName: unknown, opts: Opts = { cookie }) =>
    call("PATCH", "/v1/me", { ...opts, body: { displayName } });
  const nameOf = async (id: string) =>
    (await db.query("SELECT display_name FROM users WHERE id = $1", [id])).rows[0].display_name as string;

  before(async () => {
    cookie = await loginCookie("veli@ornek.com");
  });
  after(async () => {
    await updateUser(db, ids.veli!, { displayName: "Veli" });
  });

  test("kişi kendi adını değiştirir; yanıt GET /v1/me ile aynı, başkasının adı değişmez", async () => {
    const res = await call("PATCH", "/v1/me", {
      cookie,
      body: { displayName: "Veli Çağrı Öztürk", id: ids.admin, isAdmin: true, status: "suspended" },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.user.displayName, "Veli Çağrı Öztürk");
    assert.equal(res.body.user.id, ids.veli);
    assert.equal(res.body.user.isAdmin, false);
    assert.equal(res.body.user.status, "active");
    assert.deepEqual(res.body, (await call("GET", "/v1/me", { cookie })).body);
    assert.equal(await nameOf(ids.admin!), "Yönetici");
  });

  test("baştaki/sondaki boşluk atılır, ardışık boşluklar teke iner; 120 karakter sınırı dahil", async () => {
    assert.equal((await rename("  Veli \u00a0  Demir ")).body.user.displayName, "Veli Demir");
    const longest = "ş".repeat(120);
    assert.equal((await rename(` ${longest} `)).body.user.displayName, longest);
  });

  test("boş, uzun ve gizli karakterli ad 400; ad değişmez", async () => {
    assert.equal((await rename("Veli Demir")).status, 200);
    const cases: Array<[string, unknown, RegExp]> = [
      ["boş", "", /Ad gerekli/],
      ["yalnızca boşluk", "   ", /Ad gerekli/],
      ["eksik", undefined, /Ad gerekli/],
      ["metin değil", 42, /Ad gerekli/],
      ["uzun", "a".repeat(121), /en fazla 120/],
      ["NUL", "Ve\u0000li", /görünmez/],
      ["satır sonu", "Veli\nYönetici", /görünmez/],
      ["sıfır genişlik", "Ve\u200bli", /görünmez/],
      ["bidi geçersiz kılma", "Veli\u202eicitenöY", /görünmez/],
      ["bidi yalıtma", "\u2066Veli\u2069", /görünmez/],
      ["BOM", "\ufeffVeli", /görünmez/],
      ["boş görünen harf", "\u3164", /görünmez/],
    ];
    for (const [label, value, message] of cases) {
      const res = await rename(value);
      assert.equal(res.status, 400, label);
      assert.match(res.body.message, message, label);
    }
    assert.equal(await nameOf(ids.veli!), "Veli Demir");
  });

  test("oturumsuz 401, CSRF başlıksız 403, API anahtarıyla 403 session_required", async () => {
    const before = await nameOf(ids.veli!);
    assert.equal((await rename("Kimse", {})).status, 401);
    const csrf = await rename("Kimse", { cookie, csrf: false });
    assert.equal(csrf.status, 403);
    assert.equal(csrf.body.error, "csrf");
    const key = await rename("Kimse", { bearer: veliKey });
    assert.equal(key.status, 403);
    assert.equal(key.body.error, "session_required");
    assert.equal(await nameOf(ids.veli!), before);
  });

  test("yeni ad organizasyon üye listesinde ekip arkadaşına görünür", async () => {
    const mate = await createUser(db, "ad-arkadas@ornek.com", "Arkadaş");
    const org = await createOrg(db, mate.id, "Ad Testi", "ad-testi");
    await addOrgMember(db, org.id, ids.veli!, "member");
    try {
      assert.equal((await rename("Veli Yeni")).status, 200);
      const list = await call("GET", `/v1/orgs/${org.id}/members`, { bearer: await newApiKey(mate.id) });
      assert.equal(list.status, 200);
      const byId = new Map(list.body.map((m: { id: string; displayName: string }) => [m.id, m.displayName]));
      assert.equal(byId.get(ids.veli!), "Veli Yeni");
      assert.equal(byId.get(mate.id), "Arkadaş");
    } finally {
      // Sonraki testler toplam kullanıcı/anahtar sayılarına bakar.
      await db.query("DELETE FROM organizations WHERE id = $1", [org.id]);
      await db.query("DELETE FROM users WHERE id = $1", [mate.id]);
    }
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
    assert.equal(stats.body.apiKeys, 2);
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
    // orgId ile davet için admin o org'un owner/admin'i olmalı
    ids.adminOrg = (await createOrg(db, ids.admin!, "Yönetici Org", "yonetici-org")).id;
    const first = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "can@ornek.com", orgId: ids.adminOrg },
    });
    const second = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "can@ornek.com", orgId: ids.adminOrg },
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
      [[ids.adminOrg, "member"]],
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

    assert.equal((await call("GET", "/v1/me", { bearer: veliKey })).status, 200);
    const res = await call("POST", `/v1/auth/invitations/${token}/accept`, { body: { password: "sifirlanan-sifre" } });
    assert.equal(res.status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie: old })).status, 401);
    // Sıfırlama API anahtarlarını da iptal eder
    assert.equal((await call("GET", "/v1/me", { bearer: veliKey })).status, 401);
    const keys = await call("GET", "/v1/api-keys", { cookie: res.cookie });
    assert.ok(keys.body.every((k: { revokedAt: string | null }) => k.revokedAt !== null));
    veliKey = await newApiKey(ids.veli!);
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

  test("askıya alma oturumları iptal eder; API anahtarı ve MCP 403 alır", async () => {
    const sus = await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { status: "suspended" } });
    assert.equal(sus.status, 200);
    assert.equal(sus.body.user.status, "suspended");

    // Askıya alma web oturumlarını hemen iptal eder (çerez artık geçersiz).
    assert.equal((await call("GET", "/v1/me", { cookie: veli })).status, 401);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM web_sessions WHERE user_id = $1 AND revoked_at IS NULL", [ids.veli])).rows[0].n, 0);
    for (const res of [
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
    // API anahtarı geri döner; web oturumları askıya almada iptal edildi → yeniden giriş gerekir
    assert.equal((await call("GET", "/v1/me", { bearer: veliKey })).status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie: veli })).status, 401);
    veli = await loginCookie("veli@ornek.com");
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

describe("güvenlik sertleştirmeleri", () => {
  let admin = "";
  before(async () => {
    admin = await loginCookie("yonetici@ornek.com");
  });

  test("son admin koruması eşzamanlı isteklerde de geçerli (atomik)", async () => {
    // Bu noktada iki etkin admin var: yönetici ve Veli. İkisi aynı anda birbirini düşürür.
    const veli = await loginCookie("veli@ornek.com");
    const stats = await call("GET", "/v1/admin/stats", { cookie: admin });
    assert.equal(stats.body.users.admins, 2);
    const [a, b] = await Promise.all([
      call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { isAdmin: false } }),
      call("PATCH", `/v1/admin/users/${ids.admin}`, { cookie: veli, body: { isAdmin: false } }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE is_admin AND status = 'active'");
    assert.equal(rows[0].n, 1);
    // Başlangıç durumuna dön: yalnızca yönetici admin
    await updateUser(db, ids.admin!, { isAdmin: true });
    await updateUser(db, ids.veli!, { isAdmin: false, displayName: "Veli" });
  });

  test("API anahtarı hesap/yetki yönetimi yapamaz: 403 session_required", async () => {
    for (const [method, url, body] of [
      ["GET", "/v1/admin/stats", undefined],
      ["GET", "/v1/admin/users", undefined],
      ["POST", "/v1/admin/invitations", { email: "anahtar@ornek.com" }],
      ["PATCH", `/v1/admin/users/${ids.veli}`, { isAdmin: true }],
      ["POST", `/v1/admin/users/${ids.veli}/reset-link`, undefined],
      ["POST", "/v1/auth/password", { currentPassword: PASSWORD, newPassword: "yeni-sifre-12345" }],
      ["POST", "/v1/api-keys", { name: "kopya" }],
      ["DELETE", "/v1/api-keys/00000000-0000-0000-0000-000000000000", undefined],
    ] as const) {
      const res = await call(method, url, { bearer: adminKey, body });
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.body.error, "session_required", `${method} ${url}`);
    }
    // Anahtarla kalan her şey çalışır
    assert.equal((await call("GET", "/v1/me", { bearer: adminKey })).status, 200);
    assert.equal((await call("GET", "/v1/api-keys", { bearer: adminKey })).status, 200);
    // Web paneli (çerez) anahtar oluşturup iptal edebilir
    const created = await call("POST", "/v1/api-keys", { cookie: admin, body: { name: "panel" } });
    assert.equal(created.status, 201);
    assert.equal((await call("DELETE", `/v1/api-keys/${created.body.id}`, { cookie: admin })).status, 204);
  });

  test("başka bir adminin sıfırlama bağlantısı panelden üretilemez", async () => {
    const other = await createUser(db, "ikinci-admin@ornek.com", "İkinci Admin", { isAdmin: true });
    const res = await call("POST", `/v1/admin/users/${other.id}/reset-link`, { cookie: admin });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "forbidden");
    assert.match(res.body.message, /invite-link/);
    // Admin olmayan kullanıcı için çalışır
    assert.equal((await call("POST", `/v1/admin/users/${ids.veli}/reset-link`, { cookie: admin })).status, 201);
    await updateUser(db, other.id, { isAdmin: false, status: "suspended" });
  });

  test("orgId ile davet yalnızca o org'un owner/admin'i için", async () => {
    // Yönetici, Veli'nin org'unda üye değil
    const foreign = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "yabanci-org@ornek.com", orgId: ids.veliOrg },
    });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.body.error, "forbidden");
    const missing = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "yabanci-org@ornek.com", orgId: "00000000-0000-0000-0000-000000000000" },
    });
    assert.equal(missing.status, 403, "olmayan org da 403 (varlık sızdırılmaz)");

    const own = await createOrg(db, ids.admin!, "Yönetim", "yonetim-org");
    const ok = await call("POST", "/v1/admin/invitations", {
      cookie: admin,
      body: { email: "kendi-org@ornek.com", orgId: own.id },
    });
    assert.equal(ok.status, 201);
  });

  test("giriş: IP başına dakikada 30 istek", async () => {
    const ip = "10.20.0.1";
    for (let i = 0; i < 30; i++) {
      assert.equal((await login(`olmayan-${i}@ornek.com`, "yanlis", ip)).status, 401);
    }
    const blocked = await login("yonetici@ornek.com", PASSWORD, ip);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, "rate_limited");
    assert.equal((await login("yonetici@ornek.com", PASSWORD, "10.20.0.2")).status, 200);
  });

  test("giriş: e-posta başına 15 dakikada 30 başarısız deneme (dağıtık)", async () => {
    const u = await createUser(db, "hedef@ornek.com", "Hedef");
    await setUserPassword(db, u.id, await hashPassword(PASSWORD));
    for (let i = 0; i < 30; i++) {
      assert.equal((await login("hedef@ornek.com", "yanlis-sifre", `10.30.0.${i + 1}`)).status, 401);
    }
    const blocked = await login("hedef@ornek.com", PASSWORD, "10.30.1.1");
    assert.equal(blocked.status, 429);
    // Başka hesaplar etkilenmez
    assert.equal((await login("yonetici@ornek.com", PASSWORD, "10.30.1.1")).status, 200);
  });

  test("şifre değişikliği ve davet uçları IP başına sınırlı", async () => {
    const ip = "10.40.0.1";
    const cookie = await loginCookie("yonetici@ornek.com");
    for (let i = 0; i < 10; i++) {
      const res = await call("POST", "/v1/auth/password", {
        cookie,
        ip,
        body: { currentPassword: "yanlis-sifre", newPassword: "yeni-sifre-12345" },
      });
      assert.equal(res.status, 400);
    }
    const blocked = await call("POST", "/v1/auth/password", {
      cookie,
      ip,
      body: { currentPassword: PASSWORD, newPassword: "yeni-sifre-12345" },
    });
    assert.equal(blocked.status, 429);
    // Kullanıcı başına hatalı şifre sınırı (10) da doldu: başka IP'den de engellenir
    const perUser = await call("POST", "/v1/auth/password", {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: "yeni-sifre-12345" },
    });
    assert.equal(perUser.status, 429);

    const invIp = "10.40.0.2";
    for (let i = 0; i < 30; i++) {
      assert.equal((await call("GET", `/v1/auth/invitations/uydurma-${i}`, { ip: invIp })).status, 404);
    }
    assert.equal((await call("GET", "/v1/auth/invitations/uydurma", { ip: invIp })).status, 429);
    assert.equal(
      (await call("POST", "/v1/auth/invitations/uydurma/accept", { ip: invIp, body: { password: "herhangi-sifre-1" } })).status,
      429,
    );
  });

  test("girdi sınırları: uzun e-posta 400, büyük gövde 413", async () => {
    const long = `${"a".repeat(250)}@ornek.com`;
    assert.equal((await login(long, "x")).status, 400);
    assert.equal((await call("POST", "/v1/admin/invitations", { cookie: admin, body: { email: long } })).status, 400);
    const huge = await call("POST", "/v1/auth/login", { body: { email: "a@b.co", password: "x".repeat(20_000) } });
    assert.equal(huge.status, 413);
  });

  test("askıya alma ve şifre sıfırlama MCP OAuth izinlerini iptal eder", async () => {
    const client = await createOAuthClient(db, { clientId: "test-istemci", name: "Test", redirectUris: ["http://localhost/cb"] });
    const activeGrants = async () =>
      (await db.query("SELECT count(*)::int AS n FROM oauth_grants WHERE user_id = $1 AND revoked_at IS NULL", [ids.veli])).rows[0].n;
    const grant = async () => {
      const g = await upsertOAuthGrant(db, { userId: ids.veli!, clientId: client.clientId, scope: "mcp", resource: "http://panel.test/mcp" });
      await insertOAuthToken(db, { tokenHash: `h-${g.id}`, grantId: g.id, kind: "refresh", resource: "http://panel.test/mcp", ttlMs: 60_000 });
    };

    await grant();
    assert.equal(await activeGrants(), 1);
    await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { status: "suspended" } });
    assert.equal(await activeGrants(), 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM oauth_tokens WHERE revoked_at IS NULL")).rows[0].n, 0);
    await call("PATCH", `/v1/admin/users/${ids.veli}`, { cookie: admin, body: { status: "active" } });

    await grant();
    const link = await call("POST", `/v1/admin/users/${ids.veli}/reset-link`, { cookie: admin });
    const res = await call("POST", `/v1/auth/invitations/${tokenOf(link.body.url)}/accept`, { body: { password: PASSWORD } });
    assert.equal(res.status, 200);
    assert.equal(await activeGrants(), 0);
    veliKey = await newApiKey(ids.veli!);
  });

  test("org üyesi ekleme e-posta varlığını sızdırmaz", async () => {
    const org = await createOrg(db, ids.admin!, "Keşif", "kesif-org");
    const missing = await call("POST", `/v1/orgs/${org.id}/members`, { cookie: admin, body: { email: "hic-yok@ornek.com" } });
    const invited = await call("POST", "/v1/admin/invitations", { cookie: admin, body: { email: "bekleyen@ornek.com" } });
    assert.equal(invited.status, 201);
    const pending = await call("POST", `/v1/orgs/${org.id}/members`, { cookie: admin, body: { email: "bekleyen@ornek.com" } });
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body, pending.body);
    assert.equal(missing.body.message, "Kullanıcı davet edilemedi");
    assert.equal(
      (await call("POST", `/v1/orgs/${org.id}/members`, { cookie: admin, body: { email: "veli@ornek.com" } })).status,
      200,
    );
  });
});

describe("çerez adı ve vekil ayarı (yerel geliştirme yapılandırması)", () => {
  let dev: FastifyInstance;
  before(async () => {
    dev = await buildServer({ db, config: { ...config, sessionCookieSecure: false, trustProxy: true }, embedder: null });
    dev.get("/__ip", async (req) => ({ ip: req.ip }));
  });
  after(async () => {
    await dev?.close();
  });

  test("Secure kapalıyken çerez adı mc_session; __Host- adı kabul edilmez", async () => {
    const res = await dev.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: "yonetici@ornek.com", password: PASSWORD },
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "10.50.0.1" },
    });
    assert.equal(res.statusCode, 200);
    const raw = String(res.headers["set-cookie"]);
    assert.match(raw, /^mc_session=/);
    assert.ok(!raw.includes("Secure"));
    const token = raw.match(/^mc_session=([^;]*)/)![1]!;
    assert.equal((await dev.inject({ url: "/v1/me", headers: { cookie: `mc_session=${token}` } })).statusCode, 200);
    // Üretim sunucusu (Secure) yalnızca __Host- adını okur
    const prod = await app.inject({ url: "/v1/me", headers: { cookie: `mc_session=${token}` } });
    assert.equal(prod.statusCode, 401);
    assert.equal((await app.inject({ url: "/v1/me", headers: { cookie: `${COOKIE}=${token}` } })).statusCode, 200);
  });

  test("TRUST_PROXY: yalnızca geri döngüden gelen X-Forwarded-For'a güvenilir", async () => {
    const viaCaddy = await dev.inject({ url: "/__ip", remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": "203.0.113.7" } });
    assert.equal(viaCaddy.json().ip, "203.0.113.7");
    const direct = await dev.inject({ url: "/__ip", remoteAddress: "198.51.100.9", headers: { "x-forwarded-for": "203.0.113.7" } });
    assert.equal(direct.json().ip, "198.51.100.9");
    // İstemcinin uydurduğu XFF zincirinde yalnızca Caddy'nin eklediği son değer kullanılır
    const spoof = await dev.inject({
      url: "/__ip",
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.8" },
    });
    assert.equal(spoof.json().ip, "203.0.113.8");
  });
});
