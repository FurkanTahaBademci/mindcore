# MINDCORE — Google Antigravity

| Özellik | Durum |
|---|---|
| Hafızayı okuma (MCP: `get_context`, `search_memory`, `get_memory`, `list_projects`) | Var — IDE, Uygulama ve CLI'da tek tıkla OAuth (kod yapıştırarak) |
| Açık kayıt (MCP: `save_memory`, `create_project`) | Var |
| Otomatik kayıt | Yok — Antigravity kancaları yalnızca kabuk komutu çalıştırır, MCP aracı çağıramaz |
| Kod grafiği (MCP: `code_graph_status`, `code_search`, `code_explain`, `code_path`, `code_impact`, `code_read`, `code_grep`, `prepare_graph_upload`) | Var — grafik `mindcore graph push` ya da `prepare_graph_upload` + `curl` ile yüklenir; bkz. [Kod grafiği](../README.md#kod-grafiği) |

## Klasör yapısı (Antigravity eklentisi)

Bu klasör [Antigravity eklenti biçimindedir](https://antigravity.google/docs/build-plugins):

```text
plugins/antigravity/
├── plugin.json                     # eklenti bildirimi (name: mindcore)
├── mcp_config.json                 # MCP sunucusu (serverUrl)
├── rules/mindcore.md               # trigger: always_on — ne zaman okunur / kaydedilir
├── skills/mindcore-memory/SKILL.md # hafıza kullanım becerisi
├── mcp_config.example.json         # ~/.gemini/config/mcp_config.json için örnek
└── workspace-example/.agents/mcp_config.json  # yalnızca bir proje için örnek
```

Eklenti olarak kurmak (kurallar ve beceriyle birlikte):

```bash
agy plugin validate --strict ./plugins/antigravity
agy plugin install ./plugins/antigravity
agy plugin list
```

Eklentideki sunucu çalışma anında `mindcore_mindcore` adını alır (`<eklenti>_<sunucu>`). Eklentiyi
kurduysanız aynı adresi ayrıca `mcp_config.json`'a eklemeyin; iki bağlantı oluşur.

## 1. MCP bağlantısı

### En kısa yol: CLI (`agy`)

```bash
agy mcp add --type http mindcore https://mindcore.oynasakya.com/mcp
```

Sonra `agy` içinde `/mcp` yazın, `mindcore` için **Authenticate** deyin (aşağıdaki "Onay").
Yapılandırma IDE ve Uygulama ile ortaktır.

### Elle yapılandırma

- `~/.gemini/config/mcp_config.json` — tüm projelerde geçerli (önerilen; Windows:
  `%USERPROFILE%\.gemini\config\mcp_config.json`)
- `<proje>/.agents/mcp_config.json` — yalnızca o projede (klasöre güvenilene kadar engellenir);
  örnek: [`workspace-example/.agents/mcp_config.json`](./workspace-example/.agents/mcp_config.json)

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

Uzak sunucu adresi `serverUrl` alanına yazılır (`url` de kabul edilir; yalnızca Streamable HTTP).
`oauth` bloğu, `headers` ya da anahtar **gerekmez**: Antigravity korunan kaynak üst verisini
(`/.well-known/oauth-protected-resource`) ve yetkilendirme sunucusu üst verisini okur, OAuth 2.1 + PKCE
akışını kendisi yürütür. İsteğe bağlı alanlar: `disabled`, `enabledTools` / `disabledTools`,
`timeoutSeconds`.

### İstemci kimliği nasıl belirlenir

MINDCORE iki yolu da destekler; elle bir şey yapmanız gerekmez:

1. **Client ID Metadata Document (CIMD)** — Uygulama, CLI ve IDE 2.6.0 ve üstü. Antigravity kendini
   `https://antigravity.google/oauth/client-metadata.json` adresiyle tanıtır; MINDCORE bu belgeyi
   güvenli şekilde alır. Onay ekranında **Doğrulanmış alan adı: antigravity.google** rozeti görünür.
2. **Dinamik istemci kaydı (DCR)** — daha eski sürümler ve Remote Agents. Uygulama adı
   "Google Antigravity" (uzak ajanlarda "Google Antigravity Remote") olarak, istemcinin kendi beyanıyla görünür.

### Onay

Her durumda: tarayıcıda MINDCORE açılır → **Bağla** deyin → Antigravity'nin sayfası
(`https://antigravity.google/oauth-callback`) bir **yetkilendirme kodu** gösterir → bu kodu kopyalayıp
Antigravity'ye yapıştırın. Kod tek kullanımlıktır ve 60 saniye geçerlidir; süresi dolarsa
**Authenticate**'e yeniden basın.

- **Antigravity IDE:** User Settings → Customizations → Installed MCP Servers → **Refresh** →
  `mindcore` → **Authenticate** → tarayıcıda **Bağla** → kodu kopyalayın → açılan iletişim kutusuna
  yapıştırıp **Submit** deyin.
- **Antigravity Uygulaması:** Plugins → Installed → MCP Servers → `mindcore` yanında
  **Authenticate** → tarayıcıda **Bağla** → kodu **Enter authorization code** alanına yapıştırın.
- **Antigravity CLI:** `/mcp` → `[Auth Needed]` işaretli `mindcore` → **Authenticate** → kodu
  terminale yapıştırın.

Belirteçler `~/.gemini/antigravity/mcp_oauth_tokens.json` dosyasında tutulur ve süresi dolunca
kendiliğinden yenilenir (erişim 1 saat, yenileme 90 gün). Bağlantıyı panelde **Araç bağla → Bağlı
uygulamalar** bölümünden istediğiniz an kaldırabilirsiniz.

### Remote Agents

Uzak ajanlar (`--remote-agent`) kendi ortamlarında çalışır: yerel `mcp_config.json` dosyanız ve
yerel belirteçleriniz oraya **taşınmaz**. MINDCORE'u uzak ortamda ayrıca ekleyip onaylamanız gerekir.
Uzak ajanlar DCR kullanır (`client_name: "Google Antigravity Remote"`) ve geri dönüş adresi
`https://antigravity.google.com/oauth/callback`'tir; MINDCORE ikisini de kabul eder.

### Sorun giderme

| Belirti | Ne yapın |
|---|---|
| Sunucu listede yok | IDE/Uygulamada **Refresh**; CLI'da `/mcp` → **Restart**. JSON sözdizimini ve dosya yolunu denetleyin. |
| Hep "Auth Needed" / araçlar görünmüyor | **Authenticate**'i yeniden yapın; kodu 60 saniye içinde yapıştırın. |
| "Bağlantı kurulamadı" sayfası | `serverUrl` tam olarak `https://mindcore.oynasakya.com/mcp` olmalı. Bağlantıyı kaldırıp yeniden ekleyin. |
| Belirteç bozuk ya da hesap değişti | Antigravity'yi kapatın, `~/.gemini/antigravity/mcp_oauth_tokens.json` içindeki `mindcore` kaydını (ya da dosyayı) silin, yeniden **Authenticate** deyin. |
| Bağlantı panelden kaldırıldı | Antigravity'de **Authenticate** ile yeniden onay verin. |
| Proje klasöründeki yapılandırma çalışmıyor | Klasöre güvenin (`.agents/mcp_config.json` güvenilene kadar engellenir). |

## 2. Kurallar (ajan ne zaman okusun / yazsın)

Eklenti olarak kurduysanız ([Klasör yapısı](#klasör-yapısı-antigravity-eklentisi)) kural ve `mindcore-memory`
becerisi zaten yüklüdür. Yalnızca `mcp_config.json` kullanıyorsanız iki seçenek:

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
- MCP sunucusu ve OAuth (CIMD, DCR): <https://antigravity.google/docs/build-mcp-servers>
- Eklentiler: <https://antigravity.google/docs/build-plugins>
- Beceriler: <https://antigravity.google/docs/skills>
- Remote Agents: <https://antigravity.google/docs/remote-agents>
- Hooks: <https://antigravity.google/docs/hooks>
- Kurallar / AGENTS.md: <https://antigravity.google/docs/rules>
