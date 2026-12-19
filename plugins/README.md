# Platform eklentileri

| Platform | Bağlantı (MCP + OAuth) | Açık kayıt (`save_memory`) | Otomatik kayıt | Belge |
|---|---|---|---|---|
| Claude Code | Eklenti `.mcp.json` ya da `claude mcp add`, onay `/mcp` | Var | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`), proje başına | [claude-code](./claude-code/README.md) |
| OpenAI Codex | `~/.codex/config.toml`, onay `codex mcp login` | Var | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`), proje başına | [codex](./codex/README.md) |
| Cursor | `.cursor/mcp.json` ya da kurulum bağlantısı | Var | Yok — kancalar MCP aracı çağıramaz; kurallarla `save_memory` | [cursor](./cursor/README.md) |
| Google Antigravity | `~/.gemini/config/mcp_config.json`, onay Uygulama/CLI | Var | Yok — kancalar yalnızca kabuk komutu; kurallarla `save_memory` | [antigravity](./antigravity/README.md) |
| Diğer MCP istemcileri | Adresi ekleyin | Var | Yok | [generic](./generic/README.md) |

Bütün platformlar aynı uç noktayı kullanır ve API anahtarı gerektirmez:

```text
https://mindcore.oynasakya.com/mcp      (Streamable HTTP, OAuth 2.1)
```

İstemci ilk bağlantıda tarayıcıyı açar; MINDCORE panelinde **Bağla** deyince bağlantı kurulur
(bkz. `docs/MCP-OAUTH.md`).

## Kayıt nasıl yapılır

- **Açık kayıt:** Ajan, talimat dosyasındaki kurallara göre önemli anlarda (karar, kök neden,
  proje kuralı, kullanıcı isteği) `save_memory` çağırır. Her platformda çalışır. Ortak talimat
  parçası: [`generic/AGENTS.md`](./generic/AGENTS.md).
- **Otomatik kayıt:** Platformun kanca sistemi, olay anında MINDCORE'un `capture_messages`
  aracını **platformun kendi MCP bağlantısıyla** çağırır; ayrı anahtar ya da betik yoktur. Yalnızca
  resmî olarak `mcp_tool` kanca türü sunan platformlarda yapılır. Varsayılan olarak kapalıdır;
  kanca bloğu bir projenin ayar dosyasına eklenerek o proje için açılır.

Hiçbir eklenti, kullanıcı bir projede açıkça açmadıkça konuşma içeriği göndermez.
