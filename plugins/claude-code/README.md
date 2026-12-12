# MINDCORE — Claude Code eklentisi

İki parçadan oluşur:

1. **MCP bağlantısı** (`.mcp.json`): Claude, `get_context`, `search_memory`, `get_memory`,
   `save_memory`, `list_projects` araçlarıyla ortak hafızayı kullanır.
2. **Kayıt kancası** (`hooks/hooks.json` → `scripts/capture.mjs`): Her yanıttan sonra
   (`Stop`) ve oturum sonunda (`SessionEnd`) yeni mesajları API'ye gönderir.

## Kurulum

```bash
# Ortam değişkenleri (kabuk profilinize ekleyin)
export MINDCORE_API_URL=http://localhost:8787
export MINDCORE_API_KEY=mc_...

# Geliştirme sırasında eklentiyi doğrudan yükleyin
claude --plugin-dir ./plugins/claude-code
```

## İzin (opt-in)

Kayıt **varsayılan olarak kapalıdır**. Bir projede açmak için proje köküne
`.mindcore.json` koyun:

```json
{
  "orgId": "<org uuid>",
  "projectId": "<proje uuid>",
  "capture": "auto",
  "scope": "personal"
}
```

- `capture`: `"auto"` dışındaki her değer kaydı kapatır.
- `scope`: `personal` (yalnızca siz), `team` (`teamId` ya da projenin ekibi), `org`.
- Gönderilmeden önce bilinen gizli anahtar biçimleri sunucuda maskelenir.
- Araç çağrıları ve çıktıları şimdilik gönderilmez; yalnızca kullanıcı/asistan metni.
