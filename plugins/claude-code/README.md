# MINDCORE — Claude Code eklentisi

| Özellik | Durum |
|---|---|
| Hafızayı okuma (MCP: `get_context`, `search_memory`, `get_memory`, `list_projects`) | Var — OAuth, anahtar gerekmez |
| Açık kayıt (MCP: `save_memory`, `create_project`) | Var |
| Otomatik kayıt | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`) → `capture_messages`; proje başına açılır |
| Kod grafiği (MCP: `code_graph_status`, `code_search`, `code_explain`, `code_path`, `code_impact`, `code_read`, `code_grep`, `prepare_graph_upload`) | Var — grafik `mindcore graph push` ya da `prepare_graph_upload` + `curl` ile yüklenir; bkz. [Kod grafiği](../README.md#kod-grafiği) |

Eklenti dört parçadan oluşur:

1. **MCP bağlantısı** (`.mcp.json`): yalnızca adres; Claude Code tarayıcıda OAuth onayı ister.
2. **Beceri** (`skills/mindcore-memory`): Claude'a ne zaman `get_context`, ne zaman
   `save_memory` çağıracağını söyler.
3. **Beceri** (`skills/mindcore-code-graph`): grafik varken grep'ten önce `code_*` araçlarını
   kullanmayı; grafik yoksa graphify ile yerelde üretip `mindcore graph push` ya da
   `prepare_graph_upload` + `curl` ile yüklemeyi söyler.
4. **Kayıt kancaları örneği** (`capture-hooks.example.json`): otomatik kaydı açmak isteyen
   projeler için. Eklentiyle birlikte otomatik **çalışmaz**; bilerek projeye eklenir.

## Kurulum

```bash
# Geliştirme sırasında eklentiyi doğrudan yükleyin
claude --plugin-dir ./plugins/claude-code
```

Ardından Claude Code içinde `/mcp` yazın, `plugin:mindcore:mindcore` sunucusunu seçip
**Authenticate** deyin. Tarayıcıda MINDCORE paneli açılır; **Bağla** deyince bağlantı kurulur.
Belirteç Claude Code tarafından saklanır ve yenilenir; erişimi `/mcp` menüsündeki
"Clear authentication" ile ya da panelden geri alabilirsiniz.

Sunucu adresi varsayılan olarak `https://mindcore.oynasakya.com`'dur. Yerel geliştirmede
`MINDCORE_URL` ortam değişkeniyle değiştirin (sonuna `/mcp` eklemeyin):

```bash
export MINDCORE_URL=http://localhost:8787
```

### Eklentisiz kurulum

Yalnızca MCP bağlantısı istiyorsanız eklenti yerine:

```bash
claude mcp add --transport http --scope user mindcore https://mindcore.oynasakya.com/mcp
```

ve ardından `/mcp` ile onay verin. Talimatlar için
[`../generic/AGENTS.md`](../generic/AGENTS.md) içeriğini `CLAUDE.md` dosyanıza ekleyin.

## Otomatik kayıt (proje başına, isteğe bağlı)

Claude Code'un resmî `mcp_tool` kanca türü, bir olay olduğunda bağlı bir MCP sunucusundaki
aracı **Claude Code'un kendi MCP bağlantısıyla** (yani OAuth oturumunuzla) çağırır. Ayrı bir
anahtar ya da betik gerekmez:

| Olay | Gönderilen | Kaynak alan |
|---|---|---|
| `UserPromptSubmit` | Kullanıcının yazdığı istem | `${prompt}` |
| `Stop` | Claude'un turdaki son yanıt metni | `${last_assistant_message}` |

İkisi de `capture_messages` aracına `platform: "claude-code"` ve
`sessionExternalId: ${session_id}` ile gider.

### Açma

Kayıt **varsayılan olarak kapalıdır**: eklenti kayıt kancası içermez. Bir projede açmak için
[`capture-hooks.example.json`](./capture-hooks.example.json) içindeki `hooks` bloğunu o projenin
ayar dosyasına ekleyin ve `<proje uuid>` değerini panelde gördüğünüz proje kimliğiyle değiştirin
(`projectId` satırını silerseniz kayıt kişisel organizasyonunuza düşer):

- `.claude/settings.local.json` — yalnızca sizin için (önerilen; Claude Code bu dosyayı git'e eklemez)
- `.claude/settings.json` — depoya eklenir ve **ekipteki herkesin** oturumu kaydedilir;
  yalnızca ekip bu konuda anlaştıysa kullanın.

Kapatmak için bloğu silmeniz yeterlidir. (Eski sürümdeki `.mindcore.json` dosyası artık
kullanılmaz: `mcp_tool` kancaları bir dosyaya bakıp kendini atlayamaz; izin, kancanın projeye
eklenmesiyle verilir.)

`server` alanı MCP sunucusunun adıdır: eklentiyle kurduysanız `plugin:mindcore:mindcore`,
`claude mcp add ... mindcore` ile kurduysanız `mindcore` yazın.

### Ne kaydedilir, ne kaydedilmez

- Kaydedilir: kullanıcı istemi ve Claude'un her turdaki **son** yanıt metni.
- Kaydedilmez: turdaki ara asistan mesajları, araç çağrıları ve çıktıları, düşünme blokları,
  dosya içerikleri, alt ajan (subagent) konuşmaları, ekli görseller.
- Bilinen gizli anahtar biçimleri sunucuda maskelenir; yine de isteme anahtar yapıştırmayın.

### Davranış ve sınırlamalar

- Kancalar Claude Code'u engellemez: sunucu bağlı değilse ya da araç hata verirse olay
  engellenmeden devam eder (`onFailure` varsayılanı `continue`).
- `UserPromptSubmit` kancası istem gönderilmeden önce çalışır; ağ gecikmesi kadar (en çok
  `timeout`, 10 sn) istemi geciktirebilir.
- Kanca OAuth akışını kendisi başlatmaz. `/mcp` ile onay verilmemişse kayıt sessizce atlanır.
- Oturum başında (`SessionStart`) MCP sunucuları henüz hazır olmadığından bu olay kullanılmaz.
- `Stop`, bir kanca turu uzatırsa aynı turda birden fazla kez çalışabilir; her seferinde
  o anki son yanıt kaydedilir.
- Oturum `--resume` ile sürdürüldüğünde yeni mesajlar aynı `session_id` altında devam eder.

## Kaynaklar

- Hooks (`mcp_tool`, `UserPromptSubmit`, `Stop` girdileri): <https://code.claude.com/docs/en/hooks>
- MCP ve OAuth: <https://code.claude.com/docs/en/mcp>
