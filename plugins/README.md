# Platform eklentileri

| Platform | Okuma (MCP) | Kayıt (capture) | Durum |
|---|---|---|---|
| Claude Code | `plugins/claude-code/.mcp.json` | Hooks: `Stop`, `SessionEnd` | Faz 1 |
| OpenAI Codex | Uzak MCP sunucusu (`config.toml`) | Platformun sunduğu olay/oturum mekanizması araştırılacak | Faz 2 |
| Cursor | `.cursor/mcp.json` | Uzantı API'si araştırılacak | Faz 2 |
| Google Antigravity | MCP ayarları | Uzantı mekanizması araştırılacak | Faz 2 |

Bütün platformlar **okuma** için aynı uç noktayı kullanır:

```
URL:     <MINDCORE_API_URL>/mcp           (Streamable HTTP)
Başlık:  Authorization: Bearer <MINDCORE_API_KEY>
```

Bu nedenle Faz 1'de her platform MCP ile hafızayı **okuyabilir** ve `save_memory`
aracıyla **açıkça kayıt** yapabilir. Otomatik kayıt (capture) eklentileri her platformun
resmî genişletme belgelerine göre ayrı ayrı yazılacaktır. Her eklenti yalnızca
`POST /v1/memories/batch` sözleşmesine uymak zorundadır (bkz. `docs/ARCHITECTURE.md`).
