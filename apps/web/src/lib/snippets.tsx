/** Kurulum rehberinde ve proje sayfasında gösterilen, kopyalanmaya hazır parçalar. */

export const KEY_PLACEHOLDER = "mc_...";

export function origin() {
  return window.location.origin;
}

export function mcpUrl() {
  return `${origin()}/mcp`;
}

export const envBash = (key: string) =>
  `# ~/.bashrc veya ~/.zshrc dosyanıza ekleyin
export MINDCORE_API_URL=${origin()}
export MINDCORE_API_KEY=${key}`;

export const envPowerShell = (key: string) =>
  `# Kalıcı kullanıcı ortam değişkenleri (yeni terminalde geçerli olur)
setx MINDCORE_API_URL "${origin()}"
setx MINDCORE_API_KEY "${key}"`;

export const claudeMcpAdd = (key: string) =>
  `claude mcp add --transport http --scope user mindcore ${mcpUrl()} \\
  --header "Authorization: Bearer ${key}"`;

export const claudePlugin = () =>
  `# Claude Code içinde:
/plugin marketplace add FurkanTahaBademci/mindcore
/plugin install mindcore@mindcore

# ya da depo klonluysa doğrudan:
claude --plugin-dir ./plugins/claude-code`;

export const genericMcpJson = (key: string) =>
  JSON.stringify(
    {
      mcpServers: {
        mindcore: {
          url: mcpUrl(),
          headers: { Authorization: `Bearer ${key}` },
        },
      },
    },
    null,
    2,
  );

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
