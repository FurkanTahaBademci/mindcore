/**
 * Kimlik altyapısının küçük parçaları: log maskeleme, scrypt eşzamanlılık sınırı,
 * hız sınırlayıcının bellek sınırı.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import Fastify from "fastify";
import { loggerOptions, redactUrl } from "./log-redact.ts";
import { hashPassword, MAX_CONCURRENT_SCRYPT, verifyPassword } from "./passwords.ts";
import { FailureLimiter } from "./rate-limit.ts";

const TOKEN = "Zm9vYmFyYmF6cXV4c2VjcmV0dG9rZW5fMTIzNDU2Nzg5";

describe("log URL maskeleme", () => {
  test("redactUrl", () => {
    assert.equal(redactUrl(`/v1/auth/invitations/${TOKEN}`), "/v1/auth/invitations/[gizli]");
    assert.equal(redactUrl(`/v1/auth/invitations/${TOKEN}/accept`), "/v1/auth/invitations/[gizli]/accept");
    assert.equal(redactUrl(`/invite/${TOKEN}?x=1`), "/invite/[gizli]?x=1");
    assert.equal(redactUrl("/oauth/authorize?client_id=a&code_challenge=b&state=c"), "/oauth/authorize?[gizli]");
    assert.equal(redactUrl("/oauth/token?code=abc&code_verifier=xyz"), "/oauth/token?[gizli]");
    assert.equal(redactUrl("/callback?code=abc&ok=1&refresh_token=r"), "/callback?code=[gizli]&ok=1&refresh_token=[gizli]");
    assert.equal(redactUrl("/v1/memories?limit=10"), "/v1/memories?limit=10");
    assert.equal(redactUrl("/v1/me"), "/v1/me");
  });

  test("Fastify istek logu belirteci yazmaz (gerçek logger ile)", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const app = Fastify({ logger: { ...loggerOptions("info"), stream } });
    app.get("/v1/auth/invitations/:token", async () => ({ ok: true }));
    app.get("/oauth/authorize", async () => ({ ok: true }));
    await app.inject({ url: `/v1/auth/invitations/${TOKEN}` });
    await app.inject({ url: `/oauth/authorize?code_challenge=${TOKEN}&state=s` });
    await app.close();
    const out = lines.join("");
    assert.ok(out.includes("/v1/auth/invitations/[gizli]"), out);
    assert.ok(out.includes("/oauth/authorize?[gizli]"), out);
    assert.ok(!out.includes(TOKEN), "belirteç logda görünmemeli");
  });
});

describe("scrypt eşzamanlılık sınırı", () => {
  test("doluyken kuyruğa almaz, 429 rate_limited döner; boşalınca yine çalışır", async () => {
    const hash = await hashPassword("dogru-sifre-123");
    const results = await Promise.allSettled(
      Array.from({ length: MAX_CONCURRENT_SCRYPT + 4 }, () => verifyPassword("dogru-sifre-123", hash)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const busy = results.filter((r) => r.status === "rejected");
    assert.equal(ok.length, MAX_CONCURRENT_SCRYPT);
    assert.equal(busy.length, 4);
    for (const r of busy) {
      const err = (r as PromiseRejectedResult).reason;
      assert.equal(err.status, 429);
      assert.equal(err.code, "rate_limited");
    }
    assert.equal(await verifyPassword("dogru-sifre-123", hash), true);
  });
});

describe("FailureLimiter", () => {
  test("pencere, sıfırlama ve istek sayacı", () => {
    const l = new FailureLimiter(3, 1000);
    for (let i = 0; i < 3; i++) l.fail("a", 0);
    assert.equal(l.isBlocked("a", 10), true);
    assert.equal(l.isBlocked("a", 1000), false, "pencere dolunca açılır");
    l.fail("b", 0);
    l.reset("b");
    assert.equal(l.isBlocked("b", 0), false);
    const h = new FailureLimiter(2, 1000);
    assert.deepEqual([h.hit("ip", 0), h.hit("ip", 0), h.hit("ip", 0)], [false, false, true]);
  });

  test("kayıt sayısı sınırlı: en eski atılır, anahtarlar kısa özet", () => {
    const l = new FailureLimiter(1, 60_000, 100);
    const long = "x".repeat(100_000);
    for (let i = 0; i < 1000; i++) l.fail(`${long}-${i}`, 0);
    assert.equal(l.size, 100);
    assert.equal(l.isBlocked(`${long}-999`, 0), true);
    assert.equal(l.isBlocked(`${long}-0`, 0), false, "en eski kayıt atılmış olmalı");
    const keys = [...(l as unknown as { entries: Map<string, unknown> }).entries.keys()];
    assert.ok(keys.every((k) => k.length === 22));
  });
});
