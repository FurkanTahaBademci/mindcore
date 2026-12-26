# MINDCORE — VS Code (GitHub Copilot)

| Özellik | Durum |
|---|---|
| Hafıza, görev ve kod grafiği araçları (MCP) | Var — OAuth, anahtar gerekmez |
| Açık kayıt (`save_memory`) | Var |
| Otomatik kayıt | Yok — talimat dosyasıyla `save_memory` |

## 1. Sunucuyu ekleyin

Panelde **Araç bağla** → **VS Code'a ekle**, ya da [`mcp.example.json`](./mcp.example.json) içeriğini şuraya koyun:

- `<proje>/.vscode/mcp.json` — yalnızca o proje; gizli bilgi içermez, depoya eklenebilir
- Komut Paleti → **MCP: Open User Configuration** — bütün projeler

Anahtar adı `servers`'tır (`mcpServers` değil).

## 2. Başlatın ve onaylayın

1. Komut Paleti (`Ctrl+Shift+P`) → **MCP: List Servers** → **mindcore** → **Start Server**.
2. VS Code oturum açmak isterse izin verin; açılan MINDCORE sayfasında **Bağla** deyin.
3. Copilot Chat'i **Agent** kipine alın. Araçlar yalnızca bu kipte kullanılır.

## 3. Talimat (isteğe bağlı)

Ajanın hafızayı ve görev listesini kendiliğinden kullanması için [`../generic/AGENTS.md`](../generic/AGENTS.md)
içindeki bölümü projenizin `AGENTS.md` ya da `.github/copilot-instructions.md` dosyasına ekleyin.

## Çalışmıyorsa

- **Tarayıcıda "Bağlantı kurulamadı … grant_types":** 2026-12-26 öncesi sunucu hatasıydı, düzeltildi. Yeniden deneyin.
- **Araçlar görünmüyor:** Agent kipinde olduğunuzu ve sunucunun **Running** olduğunu kontrol edin. Ayrıntı:
  **MCP: List Servers** → mindcore → **Show Output**. Çıktı boşsa sunucu hiç başlatılmamıştır.
- **VS Code içindeki Claude Code eklentisi:** `mcp.json` dosyasını okumaz. Sohbete `/mcp` yazıp mindcore için
  **Authenticate** deyin ([claude-code](../claude-code/README.md)).
- **VS Code içindeki Codex eklentisi:** `~/.codex/config.toml` kullanır ([codex](../codex/README.md)).
