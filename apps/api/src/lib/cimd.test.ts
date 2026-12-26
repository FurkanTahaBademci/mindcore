/**
 * Client ID Metadata Documents: SSRF korumaları (adres sınıflandırma, DNS sabitleme), yanıt doğrulama,
 * önbellek ömrü ve alan adı başına hız sınırı. Ağ kullanılmaz; DNS ve alıcı sahtedir.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import {
  CIMD_MAX_TTL_MS,
  CIMD_MIN_TTL_MS,
  CimdError,
  CimdResolver,
  cacheTtlMs,
  cimdUrlProblem,
  createSafeFetcher,
  isForbiddenAddress,
  parseCimdResponse,
  readLimited,
  type CimdFetchResult,
} from "./cimd.ts";

const ID = "https://antigravity.google/oauth/client-metadata.json";
const DOC = {
  client_id: ID,
  client_name: "Google Antigravity",
  client_uri: "https://antigravity.google",
  redirect_uris: ["https://antigravity.google/oauth-callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};
const ok = (doc: unknown = DOC, headers: Record<string, string> = {}): CimdFetchResult => ({
  status: 200,
  headers: { "content-type": "application/json", ...headers },
  body: typeof doc === "string" ? doc : JSON.stringify(doc),
});

describe("adres sınıflandırma", () => {
  test("özel, geri döngü, bağlantı yerel, çoklu yayın ve ayrılmış adresler yasak", () => {
    for (const a of [
      "127.0.0.1",
      "127.1.2.3",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "240.0.0.1",
      "198.18.0.1",
      "192.0.2.1",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::7f00:1",
      "2001:db8::1",
      "2002:7f00:1::1",
      "2001::1",
      "yerel-ad",
    ]) {
      assert.equal(isForbiddenAddress(a), true, a);
    }
  });

  test("küresel adresler serbest", () => {
    for (const a of ["8.8.8.8", "142.250.74.14", "37.140.242.202", "2607:f8b0:4005:80b::200e", "2a00:1450:4001::1"]) {
      assert.equal(isForbiddenAddress(a), false, a);
    }
  });
});

describe("belge adresi", () => {
  test("yalnızca https, 443, alan adı, yol bileşeni", () => {
    assert.equal(cimdUrlProblem(ID), null);
    assert.equal(cimdUrlProblem("https://antigravity.google:443/oauth/client-metadata.json"), null);
    for (const bad of [
      "http://antigravity.google/oauth/client-metadata.json",
      "https://antigravity.google:8443/x.json",
      "https://127.0.0.1/x.json",
      "https://[::1]/x.json",
      "https://localhost/x.json",
      "https://u:p@ornek.com/x.json",
      "https://ornek.com/x.json#a",
      "https://ornek.com/",
      "https://ornek.com/a/../b.json",
    ]) {
      assert.notEqual(cimdUrlProblem(bad), null, bad);
    }
  });
});

describe("güvenli alıcı (DNS denetimi)", () => {
  const lookupTo = (...addresses: string[]) => async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  for (const addr of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "fc00::5", "::ffff:127.0.0.1"]) {
    test(`${addr} adresine çözülen alan adı reddedilir (bağlantı açılmaz)`, async () => {
      const fetcher = createSafeFetcher({ lookup: lookupTo(addr) });
      await assert.rejects(fetcher(new URL("https://kotu.example.com/meta.json")), (e) => {
        assert.ok(e instanceof CimdError);
        assert.match(e.message, /izin verilmeyen/);
        return true;
      });
    });
  }

  test("adreslerden biri bile özelse reddedilir", async () => {
    const fetcher = createSafeFetcher({ lookup: lookupTo("8.8.8.8", "10.0.0.1") });
    await assert.rejects(fetcher(new URL("https://karisik.example.com/meta.json")), /izin verilmeyen/);
  });

  test("http şeması ve 443 dışı port DNS'e gitmeden reddedilir", async () => {
    let looked = 0;
    const fetcher = createSafeFetcher({
      lookup: async () => {
        looked++;
        return [{ address: "8.8.8.8", family: 4 }];
      },
    });
    await assert.rejects(fetcher(new URL("http://ornek.com/meta.json")), /yalnızca https/);
    await assert.rejects(fetcher(new URL("https://ornek.com:8443/meta.json")), /443/);
    assert.equal(looked, 0);
  });

  test("DNS zaman aşımı", async () => {
    const fetcher = createSafeFetcher({ lookup: () => new Promise(() => {}), timeoutMs: 50 });
    await assert.rejects(fetcher(new URL("https://yavas.example.com/meta.json")), /zaman aşımı/);
  });

  test("akış üst sınırı aşılınca kesilir", async () => {
    await assert.rejects(readLimited(Readable.from([Buffer.alloc(3000), Buffer.alloc(3000)]), 5120), /bayttan büyük/);
    assert.equal((await readLimited(Readable.from([Buffer.alloc(100)]), 5120)).length, 100);
  });
});

describe("yanıt doğrulama", () => {
  test("Antigravity belgesi kabul edilir", () => {
    const c = parseCimdResponse(ID, ok());
    assert.deepEqual(c, {
      clientId: ID,
      name: "Google Antigravity",
      uri: "https://antigravity.google/",
      redirectUris: ["https://antigravity.google/oauth-callback"],
      host: "antigravity.google",
    });
  });

  test("yönlendirme, hata durumu, yanlış içerik türü, büyük gövde, client_id uyuşmazlığı reddedilir", () => {
    const cases: [CimdFetchResult, RegExp][] = [
      [{ status: 302, headers: { location: "http://169.254.169.254/" }, body: "" }, /yönlendirme/],
      [{ status: 301, headers: {}, body: "" }, /yönlendirme/],
      [{ status: 404, headers: {}, body: "" }, /HTTP 404/],
      [ok(DOC, { "content-type": "text/html" }), /application\/json/],
      [ok(JSON.stringify({ ...DOC, pad: "x".repeat(6000) })), /bayttan büyük/],
      [ok({ ...DOC, client_id: "https://evil.example.com/meta.json" }), /client_id/],
      [ok({ ...DOC, client_id: ID + "?" }), /client_id/],
      [ok("{bozuk"), /JSON/],
      [ok([DOC]), /nesne/],
      [ok({ ...DOC, redirect_uris: ["javascript:alert(1)"] }), /redirect_uri/],
      [ok({ ...DOC, redirect_uris: ["http://evil.example/cb"] }), /redirect_uri/],
      [ok({ ...DOC, redirect_uris: [] }), /redirect_uris/],
      [ok({ ...DOC, token_endpoint_auth_method: "private_key_jwt" }), /token_endpoint_auth_method/],
      [ok({ ...DOC, client_secret: "x" }), /client_secret/],
      [ok({ ...DOC, grant_types: ["implicit"] }), /grant_types/],
      [ok({ ...DOC, grant_types: ["urn:ietf:params:oauth:grant-type:device_code"] }), /grant_types/],
      [ok({ ...DOC, grant_types: "authorization_code" }), /grant_types/],
      [ok({ ...DOC, response_types: ["token"] }), /response_types/],
    ];
    for (const [res, re] of cases) {
      assert.throws(() => parseCimdResponse(ID, res), (e) => {
        assert.ok(e instanceof CimdError, String(e));
        assert.match(e.message, re);
        return true;
      });
    }
  });

  test("ad yoksa alan adı gösterilir; denetim karakterleri temizlenir; http client_uri yok sayılır", () => {
    const { client_name: _n, ...rest } = DOC;
    assert.equal(parseCimdResponse(ID, ok(rest)).name, "antigravity.google");
    const c = parseCimdResponse(ID, ok({ ...DOC, client_name: "A\u0000\nB", client_uri: "http://x.example" }));
    assert.equal(c.name, "AB");
    assert.equal(c.uri, null);
  });

  test("application/json; charset=utf-8 kabul edilir", () => {
    assert.equal(parseCimdResponse(ID, ok(DOC, { "content-type": "application/json; charset=utf-8" })).host, "antigravity.google");
  });
});

describe("önbellek ve hız sınırı", () => {
  test("Cache-Control max-age [5 dk, 24 sa] aralığına sıkıştırılır", () => {
    assert.equal(cacheTtlMs("max-age=60"), CIMD_MIN_TTL_MS);
    assert.equal(cacheTtlMs("public, max-age=3600"), 3600_000);
    assert.equal(cacheTtlMs("max-age=999999"), CIMD_MAX_TTL_MS);
    assert.equal(cacheTtlMs("no-store"), CIMD_MIN_TTL_MS);
    assert.equal(cacheTtlMs(undefined), 3600_000);
  });

  test("önbellekten döner, süresi dolunca yeniden alır; boyut sınırlı", async () => {
    let now = 1_000_000;
    let calls = 0;
    const r = new CimdResolver(
      async (url) => {
        calls++;
        return ok({ ...DOC, client_id: url.toString() }, { "cache-control": "max-age=600" });
      },
      { now: () => now, maxEntries: 2 },
    );
    await r.resolve(ID);
    await r.resolve(ID);
    assert.equal(calls, 1);
    now += 601_000;
    await r.resolve(ID);
    assert.equal(calls, 2);
    await r.resolve("https://a.example.com/m.json");
    await r.resolve("https://b.example.com/m.json");
    assert.equal(r.cacheSize, 2);
  });

  test("eşzamanlı istekler tek alıma birleşir", async () => {
    let calls = 0;
    const r = new CimdResolver(async () => {
      calls++;
      await new Promise((res) => setTimeout(res, 10));
      return ok();
    });
    await Promise.all([r.resolve(ID), r.resolve(ID), r.resolve(ID)]);
    assert.equal(calls, 1);
  });

  test("alan adı başına hız sınırı (başarısız alımlar da sayılır)", async () => {
    let calls = 0;
    const r = new CimdResolver(
      async () => {
        calls++;
        return { status: 500, headers: {}, body: "" };
      },
      { perHostMax: 3 },
    );
    for (let i = 0; i < 3; i++) await assert.rejects(r.resolve(`https://spam.example.com/m${i}.json`), /HTTP 500/);
    await assert.rejects(r.resolve("https://spam.example.com/m9.json"), /çok fazla/);
    assert.equal(calls, 3);
    // Başka alan adı etkilenmez.
    await assert.rejects(r.resolve("https://diger.example.com/m.json"), /HTTP 500/);
  });

  test("normal biçimde olmayan adres reddedilir", async () => {
    const r = new CimdResolver(async () => ok());
    await assert.rejects(r.resolve("https://ANTIGRAVITY.google/oauth/client-metadata.json"), /normal biçim/);
  });
});
