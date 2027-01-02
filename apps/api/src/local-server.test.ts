/** Yerel sunucu parçaları: panelin API ile aynı adresten sunulması ve veri klasörü kilidi (docs/LOCAL.md). */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createPool, migrate, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { loadConfig } from "./config.ts";
import { acquireLock } from "./lib/pid-lock.ts";
import { buildServer } from "./server.ts";

const html = { accept: "text/html,application/xhtml+xml" };

describe("panelin yerel sunumu", () => {
  const root = mkdtempSync(join(tmpdir(), "mc-web-"));
  const build = (webDir?: string) =>
    buildServer({
      db,
      config: { ...loadConfig({ DATABASE_URL: "postgres://x", EMBEDDING_PROVIDER: "none", LOG_LEVEL: "silent" }), webDir },
      embedder: null,
    });
  let app: FastifyInstance;
  let db: Db;
  let stopLite: () => Promise<void>;

  before(async () => {
    const lite = await startLiteServer({ port: 36000 + Math.floor(Math.random() * 3000) });
    stopLite = lite.stop;
    db = createPool(lite.url, 1);
    await migrate(db, () => {});
    mkdirSync(join(root, "dist", "assets"), { recursive: true });
    writeFileSync(join(root, "dist", "index.html"), "<title>panel</title>");
    writeFileSync(join(root, "dist", "assets", "a-1.js"), "1");
    writeFileSync(join(root, "gizli.txt"), "gizli");
    app = await build(join(root, "dist"));
  });
  after(async () => {
    await app.close();
    await db.end();
    await stopLite();
    rmSync(root, { recursive: true, force: true });
  });

  test("dosyalar türüyle, sayfa adresleri index.html ile döner", async () => {
    const js = await app.inject({ url: "/assets/a-1.js" });
    assert.equal(js.statusCode, 200);
    assert.match(String(js.headers["content-type"]), /javascript/);
    assert.match(String(js.headers["cache-control"]), /immutable/);
    for (const url of ["/", "/graph/abc?x=1", "/invite/belirtec"]) {
      const page = await app.inject({ url, headers: html });
      assert.equal(page.statusCode, 200, url);
      assert.match(page.body, /panel/);
      assert.equal(page.headers["x-frame-options"], "DENY");
    }
  });

  test("API yolları panele düşmez", async () => {
    assert.equal((await app.inject({ url: "/v1/projects", headers: html })).statusCode, 401);
    for (const url of ["/oauth/yok", "/.well-known/yok"]) {
      const res = await app.inject({ url, headers: html });
      assert.equal(res.statusCode, 404, url);
      assert.equal(res.json().error, "not_found");
    }
    assert.equal((await app.inject({ method: "POST", url: "/graph", headers: html })).statusCode, 404);
  });

  test("klasör dışındaki dosyalar okunamaz", async () => {
    for (const url of ["/../gizli.txt", "/..%2fgizli.txt", "/%2e%2e/gizli.txt", "/assets/..%5c..%5cgizli.txt"]) {
      const res = await app.inject({ url });
      assert.ok(!res.body.includes("gizli\n") && res.body !== "gizli", url);
      assert.equal(res.statusCode, 404, url);
    }
  });

  test("webDir verilmezse (üretim) API panel sunmaz", async () => {
    const plain = await build();
    assert.equal((await plain.inject({ url: "/", headers: html })).statusCode, 404);
    await plain.close();
  });
});

test("acquireLock: yaşayan süreç engeller, ölü sürecin kilidi devralınır", () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-lock-"));
  const path = join(dir, "server.pid");
  try {
    writeFileSync(path, String(process.ppid));
    assert.throws(() => acquireLock(path), /zaten çalışıyor/);
    writeFileSync(path, "999999999");
    const release = acquireLock(path);
    assert.equal(readFileSync(path, "utf8"), String(process.pid));
    release();
    assert.ok(!existsSync(path));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
