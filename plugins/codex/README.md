# MINDCORE — OpenAI Codex

| Özellik | Durum |
|---|---|
| Hafızayı okuma (MCP: `get_context`, `search_memory`, `get_memory`, `list_projects`) | Var — uzak Streamable HTTP + OAuth, köprü gerekmez |
| Açık kayıt (MCP: `save_memory`, `create_project`) | Var |
| Otomatik kayıt | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`) → `capture_messages`; proje başına açılır |
| Kod grafiği (MCP: `code_graph_status`, `code_search`, `code_explain`, `code_path`, `code_impact`, `code_read`, `code_grep`, `prepare_graph_upload`) | Var — grafik `mindcore graph push` ya da `prepare_graph_upload` + `curl` ile yüklenir; bkz. [Kod grafiği](../README.md#kod-grafiği) |

Codex CLI, IDE eklentisi ve masaüstü uygulaması aynı `~/.codex/config.toml` yapılandırmasını
paylaşır. Codex uzak MCP sunucularını doğrudan destekler; stdio köprüsüne gerek yoktur.

## 1. MCP bağlantısı

`~/.codex/config.toml` dosyasına ekleyin (Windows: `%USERPROFILE%\.codex\config.toml`);
hazır örnek: [`config.example.toml`](./config.example.toml).

```toml
[mcp_servers.mindcore]
url = "https://mindcore.oynasakya.com/mcp"
```

Sonra bir kez onay verin:

```bash
codex mcp login mindcore
```

Tarayıcıda MINDCORE paneli açılır; **Bağla** deyince bağlantı kurulur. Belirteç Codex
tarafından saklanır ve yenilenir. IDE eklentisinde ya da masaüstü uygulamasında sunucunun
yanındaki **Authenticate** düğmesi aynı işi yapar. Codex istemci kaydını kendisi yapar
(sunucu destekliyorsa CIMD, değilse dinamik istemci kaydı).

> Codex OAuth akışını kendiliğinden başlatmaz; kimlik bilgisi yoksa sunucuya kimliksiz
> bağlanmayı dener. Araçlar görünmüyorsa `codex mcp login mindcore` çalıştırın.

Yalnızca tek bir projede kullanmak için aynı bloğu `<proje>/.codex/config.toml` dosyasına
koyabilirsiniz (yalnızca güvenilen projelerde okunur).

## 2. Talimatlar (AGENTS.md)

Codex, `~/.codex/AGENTS.md` dosyasını ve proje kökünden çalışma dizinine kadar olan her
`AGENTS.md` dosyasını okur. [`../generic/AGENTS.md`](../generic/AGENTS.md) içindeki bölümü
projenizin `AGENTS.md` dosyasına (ya da tüm projeler için `~/.codex/AGENTS.md`) ekleyin.

## 3. Otomatik kayıt (proje başına, isteğe bağlı)

Codex kancaları `command` ve `mcp_tool` türlerini destekler. `mcp_tool` kancası, Codex'in
**zaten bağlı olan** MCP sunucusundaki bir aracı çağırır; ayrı bir anahtar ya da betik gerekmez.
`input` içindeki `${alan}` ifadeleri olayın JSON girdisinden doldurulur:

| Olay | Gönderilen | Kaynak alan |
|---|---|---|
| `UserPromptSubmit` | Kullanıcının istemi | `${prompt}` |
| `Stop` | Asistanın turdaki son mesajı | `${last_assistant_message}` |

İkisi de `capture_messages` aracına `platform: "codex"` ve
`sessionExternalId: ${session_id}` ile gider.

### Açma

Kayıt **varsayılan olarak kapalıdır**. Bir projede açmak için
[`hooks.example.json`](./hooks.example.json) içeriğini o projenin `.codex/hooks.json` dosyasına
koyun ve `<proje uuid>` değerini panelde gördüğünüz proje kimliğiyle değiştirin (`projectId`
satırını silerseniz kayıt kişisel organizasyonunuza düşer). Ardından:

1. Codex'te `/hooks` komutunu çalıştırıp yeni kancaları inceleyin ve **güvenin** (trust).
   Codex, güvenilmeyen ya da sonradan değişen kancaları çalıştırmaz.
2. Proje Codex tarafından güvenilen proje olarak işaretli olmalı (proje `.codex/` dosyaları
   yalnızca güvenilen projelerde okunur).
3. Kancalar varsayılan olarak açıktır; `config.toml` içinde `[features] hooks = false` varsa kaldırın.

`.codex/hooks.json` dosyasını depoya eklerseniz kanca, depoyu güvenen **herkes** için çalışır;
yalnızca kendiniz için istiyorsanız dosyayı `.gitignore`'a ekleyin. Kapatmak için dosyayı silin.
Kancayı `~/.codex/hooks.json` dosyasına koymayın: o zaman her projedeki her oturum kaydedilir.

### Ne kaydedilir, ne kaydedilmez

- Kaydedilir: kullanıcı istemi ve asistanın her turdaki **son** mesajı.
- Kaydedilmez: turdaki ara mesajlar, araç çağrıları ve çıktıları, kabuk çıktıları, düşünme
  metinleri, dosya içerikleri.
- Codex'in transcript dosyası belgelerde kararlı bir arayüz olarak tanımlanmadığı için kullanılmaz.

### Davranış ve sınırlamalar

- Hata, bağlı olmayan sunucu ya da bulunamayan araç Codex'i engellemez.
- Kancalar sunucuyu başlatmaz ya da yeniden bağlamaz: `codex mcp login mindcore` yapılmamışsa
  veya bağlantı kopmuşsa kayıt atlanır.
- `UserPromptSubmit` kancası istem gönderilmeden önce çalışır; ağ gecikmesi kadar (en çok
  `timeout`, 10 sn) istemi geciktirebilir.
- `SessionEnd` olayı `mcp_tool` kancalarını desteklemez; bu yüzden kullanılmaz.
- Codex bulut görevleri (ChatGPT web) yerel kancaları ve `config.toml` dosyasını okumaz.

## Kaynaklar

- MCP ve OAuth: <https://developers.openai.com/codex/mcp> (→ <https://learn.chatgpt.com/docs/extend/mcp?surface=cli>)
- Hooks (`mcp_tool`, olay girdileri, güven): <https://developers.openai.com/codex/hooks> (→ <https://learn.chatgpt.com/codex/hooks.md>)
- AGENTS.md: <https://developers.openai.com/codex/guides/agents-md> (→ <https://learn.chatgpt.com/docs/agent-configuration/agents-md>)
