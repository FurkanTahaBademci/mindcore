#!/usr/bin/env node
/**
 * MINDCORE Claude Code kayıt kancası (Stop / SessionEnd).
 *
 * İzin modeli: yalnızca proje kökünde (veya üst dizinlerde) "capture": "auto"
 * içeren bir .mindcore.json varsa kayıt yapılır. Aksi hâlde hiçbir şey gönderilmez.
 *
 * Bağımlılıksız düz Node betiğidir ve Claude'u asla engellemez: her durumda 0 ile çıkar.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const API_URL = (process.env.MINDCORE_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
const API_KEY = process.env.MINDCORE_API_KEY;
const STATE_FILE = join(homedir(), ".mindcore", "claude-code-state.json");
const MAX_CHARS = 20_000;

const log = (msg) => process.stderr.write(`[mindcore] ${msg}\n`);

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function findProjectConfig(start) {
  let dir = start;
  for (;;) {
    const file = join(dir, ".mindcore.json");
    if (existsSync(file)) return file;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Transcript satırından düz metni çıkarır; araç çağrıları ve düşünme blokları alınmaz. */
function extractText(entry) {
  const content = entry?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function main() {
  const input = await readStdin();
  const { session_id: sessionId, transcript_path: transcriptPath, cwd } = input;
  if (!sessionId || !transcriptPath) return;

  const configPath = findProjectConfig(cwd ?? process.cwd());
  if (!configPath) return; // izin yok
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (config.capture !== "auto") return;
  if (!API_KEY) return log("MINDCORE_API_KEY tanımlı değil, kayıt atlandı");
  if (!config.orgId) return log(".mindcore.json içinde orgId eksik");

  const state = await loadState();
  const lines = (await readFile(transcriptPath, "utf8")).split("\n").filter(Boolean);
  const from = state[sessionId] ?? 0;
  if (from >= lines.length) return;

  const items = [];
  for (const line of lines.slice(from)) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    if (entry.isMeta || entry.isSidechain) continue;
    const text = extractText(entry).trim();
    if (!text) continue;
    items.push({
      kind: "message",
      scope: config.scope ?? "personal",
      teamId: config.teamId,
      title: entry.type === "user" ? "Kullanıcı" : "Asistan",
      content: text.slice(0, MAX_CHARS),
      tags: config.tags ?? [],
      metadata: { role: entry.type, cwd },
      sourceRef: entry.uuid,
      occurredAt: entry.timestamp,
    });
  }

  for (let i = 0; i < items.length; i += 200) {
    const res = await fetch(`${API_URL}/v1/memories/batch`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        orgId: config.orgId,
        projectId: config.projectId,
        platform: "claude-code",
        session: { externalId: sessionId },
        items: items.slice(i, i + 200),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return log(`API hatası ${res.status}: ${await res.text()}`);
  }

  state[sessionId] = lines.length;
  await mkdir(dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(state));
}

main().catch((err) => log(err?.message ?? String(err)));
