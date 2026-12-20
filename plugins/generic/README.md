# MINDCORE — herhangi bir MCP istemcisi

Streamable HTTP üzerinden uzak MCP sunucusuna bağlanabilen ve MCP OAuth'u destekleyen her
istemci MINDCORE'u kullanabilir. Platforma özel kurulumlar için `plugins/<platform>/README.md`
dosyalarına bakın.

## Bağlantı

İstemciye yalnızca adresi verin:

```text
https://mindcore.oynasakya.com/mcp      (Streamable HTTP, durumsuz)
```

İstemci ilk bağlantıda tarayıcıyı açar; MINDCORE panelinde **Bağla** deyince bağlantı kurulur.
Anahtar kopyalamak gerekmez. Sunucu, MCP yetkilendirme belirtimine uyar (OAuth 2.1 + PKCE,
RFC 9728 korunan kaynak üst verisi, RFC 8414, dinamik istemci kaydı); ayrıntılar
`docs/MCP-OAUTH.md` dosyasında. Bağlı uygulamaları panelden görüp erişimlerini geri alabilirsiniz.

Eski HTTP+SSE taşıması desteklenmez; istemcide "Streamable HTTP" / "http" türünü seçin.
(Eski API anahtarları geriye dönük uyumluluk için hâlâ çalışır, ancak yeni kurulumlarda kullanılmaz.)

### Diğer istemciler

- **Claude (web / masaüstü):** Ayarlar → Bağlayıcılar → Özel bağlayıcı ekle → adresi yapıştırın.
- **VS Code (Copilot):** `code --add-mcp '{"name":"mindcore","type":"http","url":"https://mindcore.oynasakya.com/mcp"}'`
  ya da Komut Paleti → **MCP: Add Server** → HTTP. VS Code'un MCP yapılandırma belgeleri yalnızca
  önceden kayıtlı `clientId` ile OAuth'u tarif ediyor; dinamik istemci kaydıyla adres-yalnız
  bağlantının çalıştığı bu belgelerden doğrulanamadı.

## Araçlar

| Araç | Ne yapar |
|---|---|
| `get_context` | Soruya göre ilgili kayıtları token bütçesine sığdırarak getirir |
| `search_memory` | Hibrit (kelime + anlam) arama, kısa özetler |
| `get_memory` | Bir kaydın tam içeriği |
| `save_memory` | Karar, not veya kod parçasını açıkça kaydeder |
| `list_projects` | Erişilebilen organizasyon ve projeler |
| `create_project` | Yeni bir proje oluşturur (`slug` verilmezse `name`'den üretilir) |
| `capture_messages` | Konuşma mesajlarını toplu kaydeder; ajan için değil, platform kancaları için |

## Talimat parçası

Ajanın hafızayı ne zaman okuyup ne zaman yazacağını bilmesi için [`AGENTS.md`](./AGENTS.md)
içindeki bölümü projenizin talimat dosyasına (AGENTS.md, GEMINI.md, CLAUDE.md, Cursor kuralları
vb.) kopyalayın.

## Otomatik kayıt

Otomatik kayıt yalnızca kanca olaylarından MCP aracı çağırabilen platformlarda vardır (şu an
Claude Code ve Codex, `mcp_tool` kancalarıyla; bkz. `plugins/README.md`). Diğer istemcilerde
kayıt, talimat parçasının söylediği gibi ajanın `save_memory` çağrısıyla yapılır.
