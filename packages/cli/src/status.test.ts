import { test } from "node:test";
import assert from "node:assert/strict";
import { formatBytes, interpretStatus } from "./status.ts";
import { uploadBase, errorMessage } from "./api.ts";
import { graphifyArgs, summarize } from "./graph.ts";

const SID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("durum: yüklenen snapshot iç içe nesnede bulunur", () => {
  const body = {
    active: { id: "old", status: "ready", nodeCount: 1 },
    latest: { id: SID, status: "processing" },
  };
  assert.equal(interpretStatus(body, SID).state, "processing");
  const ready = { active: { id: SID, status: "ready", nodeCount: 120, edgeCount: 300, fileCount: 12, stats: { rejected: 2 } } };
  const v = interpretStatus(ready, SID);
  assert.deepEqual(v, { state: "ready", nodes: 120, edges: 300, files: 12, stats: { rejected: 2 } });
  assert.equal(summarize(v), "120 düğüm, 300 bağlantı, 12 dosya (rejected: 2)");
  const failed = { snapshots: [{ snapshotId: SID, status: "failed", error: "schema_version 2" }] };
  assert.deepEqual(interpretStatus(failed, SID), { state: "failed", error: "schema_version 2" });
});

test("durum: snapshot henüz görünmüyorsa işleniyor; id yoksa üst düzey durum", () => {
  assert.equal(interpretStatus({ active: { id: "old", status: "ready" } }, SID).state, "processing");
  assert.equal(interpretStatus({ status: "ready", nodeCount: 3 }, undefined).nodes, 3);
  assert.equal(interpretStatus(null, SID).state, "unknown");
});

test("yükleme adresi: göreli/mutlak, parça soneki atılır", () => {
  assert.equal(uploadBase("/v1/graph-uploads/tok", "https://mc.example"), "https://mc.example/v1/graph-uploads/tok");
  assert.equal(uploadBase("https://mc.example/v1/graph-uploads/tok/graph", "https://x"), "https://mc.example/v1/graph-uploads/tok");
  assert.equal(uploadBase("https://mc.example/v1/graph-uploads/tok/", "https://x"), "https://mc.example/v1/graph-uploads/tok");
});

test("yardımcılar", () => {
  assert.deepEqual(graphifyArgs(true), ["update", "."]);
  assert.deepEqual(graphifyArgs(false), ["extract", ".", "--code-only"]);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MiB");
  assert.equal(errorMessage({ message: "Proje bulunamadı" }, 404), "Proje bulunamadı (404)");
  assert.equal(errorMessage("x", 500), "Sunucu hatası (500)");
});
