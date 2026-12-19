# MINDCORE — Google Antigravity

| Özellik | Durum |
|---|---|
| Hafızayı okuma (MCP: `get_context`, `search_memory`, `get_memory`, `list_projects`) | Var — Uygulama ve CLI'da OAuth; IDE'de belgelenmedi |
| Açık kayıt (MCP: `save_memory`) | Var |
| Otomatik kayıt | Yok — Antigravity kancaları yalnızca kabuk komutu çalıştırır, MCP aracı çağıramaz |

## 1. MCP bağlantısı

Yapılandırma dosyaları (Antigravity Uygulaması, CLI ve IDE için aynı):

- `~/.gemini/config/mcp_config.json` — tüm projelerde geçerli (önerilen)
- `<proje>/.agents/mcp_config.json` — yalnızca o projede (klasöre güvenilene kadar engellenir)

[`mcp_config.example.json`](./mcp_config.example.json):

```json
{
  "mcpServers": {
    "mindcore": {
      "serverUrl": "https://mindcore.oynasakya.com/mcp"
    }
  }
}
```

Uzak sunucu adresi `serverUrl` alanına yazılır (`url` de kabul edilir; `httpUrl` ve `sseUrl`
desteklenmez). Antigravity, desteklenen uzak sunucularda OAuth 2.0 + PKCE akışını kendisi yürütür
ve istemci kaydını dinamik istemci kaydıyla yapar; ayrıca `oauth` bloğu gerekmez.

### Onay

- **Antigravity Uygulaması:** Plugins → Installed → MCP Servers altında `mindcore` yanındaki
  **Authenticate** düğmesine basın. Tarayıcıda MINDCORE paneli açılır; **Bağla** deyin. Antigravity
  sizden bir yetkilendirme kodu isterse tarayıcıda gösterilen kodu **Enter authorization code**
  alanına yapıştırın.
- **Antigravity CLI:** `/mcp` yazın, `[Auth Needed]` işaretli `mindcore` sunucusunu seçip
  **Authenticate** deyin; gerekirse kodu terminale yapıştırın.
- **Antigravity IDE:** Belgelerde IDE için bir onay akışı tarif edilmiyor. Bağlantı kurulamazsa
  onayı Uygulama ya da CLI üzerinden verin (belirteçler `~/.gemini/antigravity/mcp_oauth_tokens.json`
  dosyasında ortak tutulur) — bu davranış doğrulanmadı.

Antigravity'nin OAuth geri dönüş adresi `https://antigravity.google/oauth-callback`'tir; süresi
dolan belirteçleri kendisi yeniler.

## 2. Kurallar (ajan ne zaman okusun / yazsın)

İki seçenek:

- [`../generic/AGENTS.md`](../generic/AGENTS.md) içeriğini proje kökündeki `AGENTS.md` (ya da
  `GEMINI.md`) dosyasına ekleyin. Bu dosyalar ön bilgi (frontmatter) gerektirmez.
- Ya da [`rules/mindcore.md`](./rules/mindcore.md) dosyasını `<proje>/.agents/rules/mindcore.md`
  olarak kopyalayın (`trigger: always_on`, her turda eklenir). `.agents/rules/` içindeki dosyalarda
  ön bilgi zorunludur; eksikse dosya sessizce yok sayılır. Alt klasörler taranmaz.

Tüm projeler için `~/.gemini/AGENTS.md` ya da `~/.gemini/config/rules/mindcore.md` kullanılabilir.

## 3. Otomatik kayıt: neden yok

Antigravity'nin resmî kancaları (`.agents/hooks.json`, `~/.gemini/config/hooks.json`) var ve her
olayda kullanıcının son istemini (`lastUserInput`) ve konuşma kaydının yolunu (`transcriptPath`)
veriyor. Ancak:

- Belgelere göre şu an yalnızca `"command"` kanca türü destekleniyor; Antigravity'nin kendi MCP
  bağlantısıyla (OAuth oturumuyla) MCP aracı çağıran bir kanca türü yok. Bir komut kancası
  MINDCORE'a ancak ayrı bir anahtarla yazabilirdi; tüm bağlantılar MCP/OAuth üzerinden olduğu
  için bu yol kullanılmıyor.
- Ayrıca asistanın yanıt metni kanca girdisinde yer almıyor ve `transcript.jsonl` dosyasının biçimi
  belgelenmemiş; yanıtı güvenilir şekilde okumanın resmî bir yolu yok.
- `Stop` kancasının `decision: "continue"` çıktısıyla her turdan sonra ajana kayıt yaptırmak
  mümkün, ama her tura ek bir model turu ekler; bu yüzden kullanılmıyor.

**Yapılacak:** Kurallar ajana önemli anlarda (karar, kök neden, proje kuralı ya da "kaydet"
dendiğinde) `save_memory` çağırmasını söyler.

## Kaynaklar

- MCP ve OAuth: <https://antigravity.google/docs/mcp>
- Hooks: <https://antigravity.google/docs/hooks>
- Kurallar / AGENTS.md: <https://antigravity.google/docs/rules>
