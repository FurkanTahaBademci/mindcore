import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_URL,
  emptyCredentials,
  LOCAL_URL,
  readCredentials,
  resolveServerUrl,
  serverAlias,
  setServer,
  writeCredentials,
} from "./credentials.ts";
import { main } from "./main.ts";

test("serverAlias: local, cloud ve tam adres", () => {
  assert.equal(serverAlias("local"), LOCAL_URL);
  assert.equal(serverAlias("cloud"), DEFAULT_URL);
  assert.equal(serverAlias("http://localhost:9000/mcp"), "http://localhost:9000");
  assert.throws(() => serverAlias("yerel"));
});

test("mindcore use: seçim giriş yapılmadan da kalıcı, bulut oturumu korunur", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-use-"));
  const path = join(dir, "credentials.json");
  const env = { dir: process.env.MINDCORE_CONFIG_DIR, url: process.env.MINDCORE_URL };
  process.env.MINDCORE_CONFIG_DIR = dir;
  delete process.env.MINDCORE_URL;
  const selected = () => resolveServerUrl(undefined, {}, readCredentials(path));
  try {
    await main(["use", "local"]);
    assert.equal(selected(), LOCAL_URL);
    await main(["use", "cloud"]);
    assert.equal(selected(), DEFAULT_URL);
    assert.ok(!existsSync(path), "oturum yokken varsayılana dönüş dosya bırakmaz");

    const creds = { clientId: "cid", accessToken: "t", expiresAt: 1 };
    writeCredentials(path, setServer(emptyCredentials(), DEFAULT_URL, creds));
    await main(["use", "local"]);
    assert.equal(selected(), LOCAL_URL);
    assert.deepEqual(readCredentials(path).servers[DEFAULT_URL], creds);
    await main(["use", "cloud"]);
    assert.equal(selected(), DEFAULT_URL);
  } finally {
    if (env.dir === undefined) delete process.env.MINDCORE_CONFIG_DIR;
    else process.env.MINDCORE_CONFIG_DIR = env.dir;
    if (env.url !== undefined) process.env.MINDCORE_URL = env.url;
    rmSync(dir, { recursive: true, force: true });
  }
});
