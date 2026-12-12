import { test } from "node:test";
import assert from "node:assert/strict";
import { redactSecrets, packContext, estimateTokens } from "./index.ts";

test("redactSecrets maskeler ve sayar", () => {
  const input = 'key = "sk-ant-abcdefghijklmnopqrstuvwxyz123456" ve password: hunter22secret';
  const { text, redactions } = redactSecrets(input);
  assert.ok(!text.includes("abcdefghijklmnop"));
  assert.ok(!text.includes("hunter22secret"));
  assert.ok(text.includes("password: [REDACTED]"));
  assert.equal(redactions, 2);
});

test("packContext bütçeyi aşmaz", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    kind: "note",
    title: `not ${i}`,
    content: "x".repeat(2000),
    filePath: null,
    createdAt: new Date("2026-01-01"),
  }));
  const packed = packContext(items, 1000);
  assert.ok(packed.usedTokens <= 1000 + 10, `used=${packed.usedTokens}`);
  assert.ok(packed.includedIds.length >= 1);
  assert.ok(packed.droppedCount > 0);
  assert.ok(estimateTokens(packed.text) <= 1010);
});
