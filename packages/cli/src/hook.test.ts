import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addHookBlock, HOOK_BEGIN, HOOK_END, hasHookBlock, hookBlock, installHook, removeHookBlock, uninstallHook } from "./hook.ts";

test("boş kanca: shebang + blok", () => {
  const out = addHookBlock(null);
  assert.ok(out.startsWith("#!/bin/sh\n"));
  assert.ok(out.includes(HOOK_BEGIN) && out.includes(HOOK_END));
  assert.ok(out.includes("mindcore graph push --quiet"));
  assert.ok(out.includes("|| true"));
});

test("var olan kanca korunur; blok shebang'in hemen altına girer (exit'ten önce)", () => {
  const existing = "#!/bin/bash\necho hi\nexit 0\n";
  const out = addHookBlock(existing);
  const lines = out.split("\n");
  assert.equal(lines[0], "#!/bin/bash");
  assert.equal(lines[1], HOOK_BEGIN);
  assert.ok(out.indexOf(HOOK_END) < out.indexOf("exit 0"));
  assert.ok(out.includes("echo hi"));
});

test("shebang'siz kanca: shebang eklenir", () => {
  const out = addHookBlock("echo legacy\n");
  assert.ok(out.startsWith("#!/bin/sh\n" + HOOK_BEGIN));
  assert.ok(out.includes("echo legacy"));
});

test("tekrar kurulum bloğu çoğaltmaz, argümanları günceller", () => {
  const once = addHookBlock("#!/bin/sh\necho a\n");
  const twice = addHookBlock(once, hookBlock(["--build"]));
  assert.equal(twice.split(HOOK_BEGIN).length - 1, 1);
  assert.ok(twice.includes("--quiet --build"));
});

test("proje ve CLI yolu kancaya güvenli yazılır", () => {
  const b = hookBlock(["--build", "--project", "a'; rm -rf x"], "C:\\Kod Klasörü\\mindcore.mjs");
  assert.ok(b.includes(`--build --project 'a'\\''; rm -rf x'`), b);
  assert.ok(b.includes("elif [ -f 'C:/Kod Klasörü/mindcore.mjs' ]"), b);
  assert.ok(hookBlock(["--project", "mindcore"]).includes("--quiet --project mindcore >"));
  assert.ok(!hookBlock().includes("elif"));
});

test("kaldırma: yalnız blok gider; geriye bir şey kalmazsa null", () => {
  const existing = "#!/bin/sh\necho a\n";
  assert.equal(removeHookBlock(addHookBlock(existing)), existing);
  assert.equal(removeHookBlock(addHookBlock(null)), null);
});

test("CRLF satır sonları korunur", () => {
  const existing = "#!/bin/sh\r\necho a\r\n";
  const out = addHookBlock(existing);
  assert.ok(!/[^\r]\n/.test(out.replace(/^.*?\r\n/, "")), "tüm satırlar CRLF olmalı");
  assert.equal(removeHookBlock(out), existing);
});

test("dosya üzerinde kurulum / kaldırma", () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-hook-"));
  try {
    const path = join(dir, "hooks", "post-commit");
    assert.equal(installHook(path), "installed");
    assert.ok(hasHookBlock(readFileSync(path, "utf8")));
    assert.equal(installHook(path), "updated");
    assert.equal(uninstallHook(path), "removed");
    assert.ok(!existsSync(path));
    assert.equal(uninstallHook(path), "not-installed");

    writeFileSync(path, "#!/bin/sh\nnpm test\n");
    installHook(path);
    assert.equal(uninstallHook(path), "kept-other");
    assert.equal(readFileSync(path, "utf8"), "#!/bin/sh\nnpm test\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
