/**
 * Kendi kendine kayıt (yönetici onaylı): kayıt, onay bekleyen/reddedilen girişleri,
 * yönetici onay/ret uçları, e-posta keşfine karşı aynı yanıt, hız sınırı ve davet modu
 * (docs/WEB-API.md "Kayıt ve onay").
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { createPool, createUser, findUserCredentials, listOrgsForUser, migrate, setUserPassword, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { hashPassword, verifyPassword } from "./lib/passwords.ts";
import { buildServer } from "./server.ts";
import type { Config } from "./config.ts";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
let config: Config;

const PASSWORD = "dogru-sifre-123";
const COOKIE = "__Host-mc_session";
let ipSeq = 0;
const nextIp = () => `10.7.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`;
const ids: Record<string, string> = {};

type Method = "GET" | "POST" | "PATCH";
interface Opts {
  cookie?: string;
  body?: unknown;
  ip?: string;
  server?: FastifyInstance;
}

async function call(method: Method, url: string, opts: Opts = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) {
    headers.cookie = `${COOKIE}=${opts.cookie}`;
    headers["x-requested-with"] = "mindcore-web";
  }
  const res = await (opts.server ?? app).inject({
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
    cookie: raw?.match(/^__Host-mc_session=([^;]*)/)?.[1] || undefined,
  };
}

const login = (email: string, password = PASSWORD) => call("POST", "/v1/auth/login", { body: { email, password } });
const register = (body: Record<string, unknown>, opts: Omit<Opts, "body"> = {}) =>
  call("POST", "/v1/auth/register", { ...opts, body: { password: PASSWORD, displayName: "Aday", ...body } });

async function loginCookie(email: string, password = PASSWORD) {
  const res = await login(email, password);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.cookie!;
}

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    // Bu makinede Windows bazı yüksek portları ayırıyor; 36000-39000 aralığı güvenli.
    const lite = await startLiteServer({ port: 36000 + Math.floor(Math.random() * 3000) });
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

  const admin = await createUser(db, "yonetici@ornek.com", "Yönetici", { isAdmin: true });
  await setUserPassword(db, admin.id, await hashPassword(PASSWORD));
  ids.admin = admin.id;
  const veli = await createUser(db, "veli@ornek.com", "Veli");
  await setUserPassword(db, veli.id, await hashPassword(PASSWORD));
  ids.veli = veli.id;
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("kayıt ve onay", () => {
  let admin = "";
  before(async () => {
    admin = await loginCookie("yonetici@ornek.com");
  });

  test("kayıt modu kimliksiz okunur (varsayılan approval)", async () => {
    const res = await call("GET", "/v1/auth/config");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { registrationMode: "approval" });
  });

  test("kayıt → onay bekliyor (403) → onay → giriş", async () => {
    const reg = await register({ email: "Ayse@Ornek.com", displayName: "Ayşe", note: "Ekibimizin notları için" });
    assert.equal(reg.status, 202);
    assert.equal(reg.body.status, "pending");

    // Doğru şifreyle: durum açıklanır; yanlış şifreyle: olağan hata.
    const pending = await login("ayse@ornek.com");
    assert.equal(pending.status, 403);
    assert.equal(pending.body.error, "pending_approval");
    assert.equal(pending.cookie, undefined);
    const wrong = await login("ayse@ornek.com", "yanlis-sifre-123");
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, "invalid_credentials");

    const stats = await call("GET", "/v1/admin/stats", { cookie: admin });
    assert.equal(stats.body.users.pending, 1);

    const list = await call("GET", "/v1/admin/registrations", { cookie: admin });
    assert.equal(list.status, 200);
    assert.equal(list.body.registrations.length, 1);
    const r = list.body.registrations[0];
    assert.equal(r.email, "ayse@ornek.com");
    assert.equal(r.displayName, "Ayşe");
    assert.equal(r.note, "Ekibimizin notları için");
    assert.equal(r.applicationCount, 1);
    assert.ok(r.createdAt && r.appliedAt);
    assert.ok(!("passwordHash" in r) && !("password_hash" in r));

    const ok = await call("POST", `/v1/admin/registrations/${r.id}/approve`, { cookie: admin });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.status, "active");
    // Onayda kişisel çalışma alanı açılır; tekrar onay 404.
    assert.equal((await listOrgsForUser(db, r.id)).length, 1);
    assert.equal((await call("POST", `/v1/admin/registrations/${r.id}/approve`, { cookie: admin })).status, 404);

    const cookie = await loginCookie("ayse@ornek.com");
    const me = await call("GET", "/v1/me", { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.status, "active");
    assert.equal(me.body.orgs.length, 1);
    assert.equal((await call("GET", "/v1/admin/stats", { cookie: admin })).body.users.pending, 0);
  });

  test("ret: giriş 403 registration_rejected; yeniden başvuru ve onay", async () => {
    await register({ email: "red@ornek.com", note: "deneme" });
    const id = (await call("GET", "/v1/admin/registrations", { cookie: admin })).body.registrations.find(
      (x: { email: string }) => x.email === "red@ornek.com",
    ).id;
    const rej = await call("POST", `/v1/admin/registrations/${id}/reject`, { cookie: admin });
    assert.equal(rej.status, 200);
    assert.equal(rej.body.user.status, "rejected");
    // Reddedilmiş başvuru tekrar reddedilemez.
    assert.equal((await call("POST", `/v1/admin/registrations/${id}/reject`, { cookie: admin })).status, 404);

    const res = await login("red@ornek.com");
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "registration_rejected");
    assert.equal((await login("red@ornek.com", "yanlis-sifre-123")).body.error, "invalid_credentials");

    // PATCH ile başvuru durumu değiştirilemez (onay uçları kullanılmalı).
    const patch = await call("PATCH", `/v1/admin/users/${id}`, { cookie: admin, body: { status: "active" } });
    assert.equal(patch.status, 400);

    // Yeniden başvuru: yeni şifre geçerli olur, sayaç artar.
    const again = await register({ email: "red@ornek.com", password: "yeni-sifre-4567", note: "ikinci" });
    assert.equal(again.status, 202);
    const r = (await call("GET", "/v1/admin/registrations", { cookie: admin })).body.registrations.find(
      (x: { id: string }) => x.id === id,
    );
    assert.equal(r.applicationCount, 2);
    assert.equal(r.note, "ikinci");
    assert.equal((await login("red@ornek.com", "yeni-sifre-4567")).body.error, "pending_approval");
    assert.equal((await call("POST", `/v1/admin/registrations/${id}/approve`, { cookie: admin })).status, 200);
    assert.equal((await login("red@ornek.com", "yeni-sifre-4567")).status, 200);
  });

  test("e-posta keşfine karşı aynı yanıt; mevcut hesaba dokunulmaz", async () => {
    const fresh = await register({ email: "yeni-kisi@ornek.com" });
    const existing = await register({ email: "VELI@ornek.com", password: "saldirgan-sifre-1", displayName: "Kötü" });
    assert.equal(existing.status, fresh.status);
    assert.deepEqual(existing.body, fresh.body);

    const creds = await findUserCredentials(db, { email: "veli@ornek.com" });
    assert.equal(creds!.user.status, "active");
    assert.equal(creds!.user.displayName, "Veli");
    assert.ok(await verifyPassword(PASSWORD, creds!.passwordHash!));
    assert.equal((await login("veli@ornek.com", "saldirgan-sifre-1")).status, 401);
    assert.equal((await login("veli@ornek.com")).status, 200);

    // Bekleyen başvurunun şifresi de değişmez.
    const dup = await register({ email: "yeni-kisi@ornek.com", password: "baska-sifre-999" });
    assert.deepEqual(dup.body, fresh.body);
    assert.equal((await login("yeni-kisi@ornek.com")).body.error, "pending_approval");
    assert.equal((await login("yeni-kisi@ornek.com", "baska-sifre-999")).body.error, "invalid_credentials");
  });

  test("girdi doğrulaması: kısa şifre, uzun not/e-posta 400; büyük gövde 413", async () => {
    assert.equal((await register({ email: "k1@ornek.com", password: "kisa" })).status, 400);
    assert.equal((await register({ email: "k2@ornek.com", note: "x".repeat(501) })).status, 400);
    assert.equal((await register({ email: `${"a".repeat(250)}@ornek.com` })).status, 400);
    assert.equal((await register({ email: "k3@ornek.com", displayName: "  " })).status, 400);
    const huge = await register({ email: "k4@ornek.com", note: "x".repeat(20_000) });
    assert.equal(huge.status, 413);
  });

  test("hız sınırı: IP başına ve e-posta başına", async () => {
    const ip = "10.9.9.9";
    for (let i = 0; i < 10; i++) assert.equal((await register({ email: `ip${i}@ornek.com` }, { ip })).status, 202);
    const blocked = await register({ email: "ip-son@ornek.com" }, { ip });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, "rate_limited");

    for (let i = 0; i < 3; i++) assert.equal((await register({ email: "tekrar@ornek.com" })).status, 202);
    assert.equal((await register({ email: "TEKRAR@ornek.com" })).status, 429);
  });

  test("admin olmayan başvuruları göremez ve onaylayamaz", async () => {
    const veli = await loginCookie("veli@ornek.com");
    await register({ email: "bekleyen@ornek.com" });
    const id = (await call("GET", "/v1/admin/registrations", { cookie: admin })).body.registrations.find(
      (x: { email: string }) => x.email === "bekleyen@ornek.com",
    ).id;
    assert.equal((await call("GET", "/v1/admin/registrations", { cookie: veli })).status, 403);
    for (const action of ["approve", "reject"]) {
      const res = await call("POST", `/v1/admin/registrations/${id}/${action}`, { cookie: veli });
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "forbidden");
    }
    // Kimliksiz: 401.
    assert.equal((await call("POST", `/v1/admin/registrations/${id}/approve`)).status, 401);
    assert.equal((await login("bekleyen@ornek.com")).body.error, "pending_approval");
  });
});

describe("davet modu (REGISTRATION_MODE=invite)", () => {
  let inviteApp: FastifyInstance;
  before(async () => {
    inviteApp = await buildServer({ db, config: { ...config, registrationMode: "invite" }, embedder: null });
  });
  after(async () => {
    await inviteApp?.close();
  });

  test("kayıt ucu kapalı, yapılandırma invite döner", async () => {
    const cfg = await call("GET", "/v1/auth/config", { server: inviteApp });
    assert.deepEqual(cfg.body, { registrationMode: "invite" });
    const res = await call("POST", "/v1/auth/register", {
      server: inviteApp,
      body: { email: "kapali@ornek.com", displayName: "Kapalı", password: PASSWORD },
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "registration_closed");
    assert.equal(await findUserCredentials(db, { email: "kapali@ornek.com" }), null);
  });
});
