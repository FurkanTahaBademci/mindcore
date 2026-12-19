/** Kurulum rehberinde ve proje sayfasında gösterilen, kopyalanmaya hazır parçalar. */

export function origin() {
  return window.location.origin;
}

export function mcpUrl() {
  return `${origin()}/mcp`;
}

export const mindcoreJson = (orgId: string, projectId?: string) =>
  JSON.stringify(
    {
      orgId,
      ...(projectId ? { projectId } : {}),
      capture: "auto",
      scope: "personal",
    },
    null,
    2,
  );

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
