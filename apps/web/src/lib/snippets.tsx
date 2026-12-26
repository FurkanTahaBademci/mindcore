/** Kurulum rehberinde ve proje sayfasında gösterilen, kopyalanmaya hazır parçalar. */

export function origin() {
  return window.location.origin;
}

export function mcpUrl() {
  return `${origin()}/mcp`;
}

/* ---------- Otomatik kayıt ve kurallar ----------
 * Kaynak: plugins/claude-code/capture-hooks.example.json, plugins/codex/hooks.example.json,
 * plugins/cursor/rules/mindcore.mdc, plugins/antigravity/rules/mindcore.md, plugins/codex/config.example.toml,
 * plugins/antigravity/mcp_config.example.json. Bu dosyalar değişirse buradaki üreticileri de güncelleyin.
 */

export type CapturePlatform = "claude-code" | "codex";

/** Claude Code'da MCP sunucusunun adı: `claude mcp add ... mindcore` ile "mindcore", eklentiyle "plugin:mindcore:mindcore". */
export const CLAUDE_SERVER_NAMES = { mcp: "mindcore", plugin: "plugin:mindcore:mindcore" } as const;

/**
 * `capture_messages` aracını çağıran `mcp_tool` kancaları (UserPromptSubmit → istem, Stop → son yanıt).
 * Proje kimliği verilmezse `projectId` satırı yazılmaz; kayıt kişisel organizasyona düşer.
 */
export function captureHooksJson(platform: CapturePlatform, opts: { projectId?: string; server?: string } = {}) {
  const server = opts.server ?? "mindcore";
  const hook = (role: "user" | "assistant", content: string) => ({
    hooks: [
      {
        type: "mcp_tool",
        server,
        tool: "capture_messages",
        timeout: 10,
        input: {
          platform,
          sessionExternalId: "${session_id}",
          ...(opts.projectId ? { projectId: opts.projectId } : {}),
          scope: "personal",
          items: [{ role, content }],
        },
      },
    ],
  });
  return JSON.stringify(
    {
      hooks: {
        UserPromptSubmit: [hook("user", "${prompt}")],
        Stop: [hook("assistant", "${last_assistant_message}")],
      },
    },
    null,
    2,
  );
}

const RULES_BODY = `Bu projede \`mindcore\` MCP sunucusu bağlıdır. Ekibin geçmiş kararları, konuşmaları ve
notları orada tutulur.

- Yeni bir göreve başlamadan önce görevi özetleyen bir \`query\` ile \`get_context\` çağır.
  Proje kimliğini bilmiyorsan \`list_projects\` ile bul ve \`projectId\` ver.
- Geçmişe dair sorularda ("neden böyle yaptık", "ne karar vermiştik") tahmin etme; önce
  \`get_context\` ya da \`search_memory\` çağır. Tam kayıt için \`get_memory\` kullan.
- Dönen bağlam bir ipucudur; kodla çelişirse kodu esas al ve çelişkiyi söyle.
- Önemli bir teknik karar alındığında (\`kind: "decision"\`), bir hatanın kök nedeni
  bulunduğunda ya da projeye özgü bir kural öğrenildiğinde (\`kind: "note"\`) veya kullanıcı
  "kaydet" dediğinde \`save_memory\` çağır. \`title\` kısa, \`content\` tek başına anlaşılır olsun.
- \`scope\` varsayılan \`personal\`; ekip için önemliyse ve kullanıcı onaylarsa \`team\`.
- Projede ortak görev listesi varsa işe başlamadan \`list_tasks\` ile bak, alacağın işi \`claim_task\` ile üstlen, bitince
  ya da takılınca \`update_task\` ile durumunu yaz. Başkasının üstlendiği işe başlama.
- Her mesajı kaydetme. Parola, API anahtarı, token, \`.env\` içeriği veya kişisel veri asla kaydetme.
`;

/** Cursor: `.cursor/rules/mindcore.mdc` (ön bilgi zorunlu). */
export const cursorRules = () => `---
description: MINDCORE ortak hafızası — ne zaman get_context ve save_memory çağrılır
alwaysApply: true
---

${RULES_BODY}`;

/** Antigravity: `.agents/rules/mindcore.md` (ön bilgi zorunlu). */
export const antigravityRules = () => `---
trigger: always_on
---

${RULES_BODY}`;

/** Codex: `~/.codex/config.toml` (yalnızca adres; onay `codex mcp login mindcore`). */
export const codexConfigToml = () => `[mcp_servers.mindcore]
url = "${mcpUrl()}"
startup_timeout_sec = 20
tool_timeout_sec = 60`;

/** Antigravity: `~/.gemini/config/mcp_config.json`. */
export const antigravityMcpJson = () =>
  JSON.stringify({ mcpServers: { mindcore: { serverUrl: mcpUrl() } } }, null, 2);

/** Antigravity CLI: sunucuyu ekler (yapılandırmayı `~/.gemini/config/mcp_config.json`'a yazar). */
export const antigravityAgyCommand = () => `agy mcp add --type http mindcore ${mcpUrl()}`;

/* ---------- Tek tıkla (OAuth) kurulum ---------- */

function base64Utf8(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Cursor MCP kurulum bağlantısı: config = sunucu yapılandırması (adsız), base64 + URL kodlu. */
export const cursorInstallLink = () =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=mindcore&config=${encodeURIComponent(
    base64Utf8(JSON.stringify({ url: mcpUrl() })),
  )}`;

/** VS Code MCP kurulum bağlantısı: JSON.stringify + URL kodlama. */
export const vscodeInstallLink = (insiders = false) =>
  `${insiders ? "vscode-insiders" : "vscode"}:mcp/install?${encodeURIComponent(
    JSON.stringify({ name: "mindcore", type: "http", url: mcpUrl() }),
  )}`;

export const claudeCodeOAuth = () => `claude mcp add --transport http --scope user mindcore ${mcpUrl()}`;
