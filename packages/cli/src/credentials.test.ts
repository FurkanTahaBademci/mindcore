import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_URL,
  emptyCredentials,
  needsRefresh,
  normalizeUrl,
  readCredentials,
  removeServer,
  resolveServerUrl,
  setServer,
  withFileLock,
  writeCredentials,
} from "./credentials.ts";

const creds = (t: string) => ({ clientId: "cid", accessToken: `mco_${t}`, refreshToken: `mcr_${t}`, expiresAt: 10_000 });

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "mc-cred-"));
  return { dir, path: join(dir, "sub", "credentials.json"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("normalizeUrl: sondaki / ve /mcp atılır, host küçük harf", () => {
  assert.equal(normalizeUrl("https://MindCore.Example.com/mcp/"), "https://mindcore.example.com");
  assert.equal(normalizeUrl("http://localhost:8787/"), "http://localhost:8787");
  assert.throws(() => normalizeUrl("ftp://x"));
  assert.throws(() => normalizeUrl("https://u:p@x"));
  assert.throws(() => normalizeUrl("not a url"));
});

test("sunucu adresi önceliği: --url > MINDCORE_URL > son giriş > varsayılan", () => {
  const f = setServer(emptyCredentials(), "https://last.example", creds("a"));
  assert.equal(resolveServerUrl("https://flag.example", { MINDCORE_URL: "https://env.example" }, f), "https://flag.example");
  assert.equal(resolveServerUrl(undefined, { MINDCORE_URL: "https://env.example/" }, f), "https://env.example");
  assert.equal(resolveServerUrl(undefined, {}, f), "https://last.example");
  assert.equal(resolveServerUrl(undefined, {}, emptyCredentials()), DEFAULT_URL);
});

test("yaz/oku: klasör oluşturulur, POSIX'te 0600; son sunucu silinince dosya silinir", () => {
  const t = tmp();
  try {
    assert.deepEqual(readCredentials(t.path), emptyCredentials());
    let f = setServer(emptyCredentials(), "https://a.example", creds("a"));
    f = setServer(f, "https://b.example", creds("b"));
    writeCredentials(t.path, f);
    if (process.platform !== "win32") assert.equal(statSync(t.path).mode & 0o777, 0o600);
    const back = readCredentials(t.path);
    assert.equal(back.current, "https://b.example");
    assert.equal(back.servers["https://a.example"]?.accessToken, "mco_a");

    f = removeServer(back, "https://b.example");
    assert.equal(f.current, "https://a.example");
    writeCredentials(t.path, f);
    writeCredentials(t.path, removeServer(readCredentials(t.path), "https://a.example"));
    assert.ok(!existsSync(t.path));
  } finally {
    t.done();
  }
});

test("bozuk dosya: açıklayıcı hata, içerik sızdırılmaz; geçersiz kayıtlar atlanır", () => {
  const t = tmp();
  try {
    writeCredentials(t.path, setServer(emptyCredentials(), "https://a.example", creds("a")));
    writeFileSync(t.path, "{ mco_secret");
    assert.throws(
      () => readCredentials(t.path),
      (e: Error) => /geçersiz JSON/.test(e.message) && !e.message.includes("mco_secret"),
    );
    writeFileSync(t.path, JSON.stringify({ servers: { "https://x": { accessToken: 1 }, "https://y": creds("y") } }));
    assert.deepEqual(Object.keys(readCredentials(t.path).servers), ["https://y"]);
    assert.ok(readFileSync(t.path, "utf8").length > 0);
  } finally {
    t.done();
  }
});

test("needsRefresh: bitişe 60 sn kala", () => {
  assert.equal(needsRefresh({ ...creds("a"), expiresAt: 100_000 }, 0), false);
  assert.equal(needsRefresh({ ...creds("a"), expiresAt: 100_000 }, 50_000), true);
});

test("dosya kilidi: aynı anda tek sahip", async () => {
  const t = tmp();
  try {
    const lock = join(t.dir, "x.lock");
    let active = 0;
    let max = 0;
    const work = () =>
      withFileLock(lock, async () => {
        active++;
        max = Math.max(max, active);
        await new Promise((r) => setTimeout(r, 30));
        active--;
      });
    await Promise.all([work(), work(), work()]);
    assert.equal(max, 1);
    assert.ok(!existsSync(lock));
  } finally {
    t.done();
  }
});
