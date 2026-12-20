# MINDCORE — Cursor

| Özellik | Durum |
|---|---|
| Hafızayı okuma (MCP: `get_context`, `search_memory`, `get_memory`, `list_projects`) | Var — OAuth, anahtar gerekmez |
| Açık kayıt (MCP: `save_memory`, `create_project`) | Var |
| Otomatik kayıt | Yok — Cursor kancaları MCP aracı çağıramaz; kayıt kurallarla, `save_memory` ile yapılır |
| Kod grafiği (MCP: `code_graph_status`, `code_search`, `code_explain`, `code_path`, `code_impact`, `code_read`, `code_grep`, `prepare_graph_upload`) | Var — grafik `mindcore graph push` ya da `prepare_graph_upload` + `curl` ile yüklenir; bkz. [Kod grafiği](../README.md#kod-grafiği) |

> Not: `cursor.com/docs` adresleri şu an `docs.grok.com/build/agents-window/...` adresine
> yönleniyor; aşağıdaki biçimler oradaki güncel belgelere göre yazılmıştır.

## 1. MCP bağlantısı

### Tek tıkla

Bu bağlantıyı tarayıcıya yapıştırın ya da tıklayın; Cursor sunucuyu eklemeyi önerir:

```text
cursor://anysphere.cursor-deeplink/mcp/install?name=mindcore&config=eyJ1cmwiOiJodHRwczovL21pbmRjb3JlLm95bmFzYWt5YS5jb20vbWNwIn0%3D
```

(`config`, `{"url":"https://mindcore.oynasakya.com/mcp"}` değerinin base64 + URL kodlamasıdır.)

### Elle

[`mcp.example.json`](./mcp.example.json) içeriğini şu dosyalardan birine koyun:

- `~/.cursor/mcp.json` — tüm projelerde geçerli (önerilen)
- `<proje>/.cursor/mcp.json` — yalnızca o projede; içinde gizli bilgi olmadığı için depoya eklenebilir

```json
{
  "mcpServers": {
    "mindcore": {
      "url": "https://mindcore.oynasakya.com/mcp"
    }
  }
}
```

### Onay

Cursor, sunucu OAuth istediğinde yetkilendirme kodu akışını PKCE ile kendisi yürütür:
sunucunun korunan kaynak üst verisinden (RFC 9728) yetkilendirme sunucusunu bulur, dinamik
istemci kaydıyla kaydolur ve tarayıcıyı açar. MINDCORE panelinde **Bağla** deyince bağlantı
kurulur; belirteç süresi dolunca Cursor yenileme belirteciyle kendisi yeniler. MCP ayarlarında
sunucu "giriş gerekli" görünürse oradan giriş başlatın.

Bulut ajanları (Cloud Agents) `~/.cursor/mcp.json` dosyasını okumaz; onlar için sunucuyu
Cursor web arayüzünden ekleyin.

## 2. Kurallar (ajan ne zaman okusun / yazsın)

[`rules/mindcore.mdc`](./rules/mindcore.mdc) dosyasını projenizde `.cursor/rules/mindcore.mdc`
olarak kopyalayın (`alwaysApply: true`, her istekte eklenir). Cursor kural dosyalarında `.mdc`
uzantısını ve ön bilgiyi (frontmatter) şart koşar; düz `.md` dosyası yok sayılır.

Cursor kök dizindeki `AGENTS.md` dosyasını da okur; isterseniz bunun yerine
[`../generic/AGENTS.md`](../generic/AGENTS.md) içeriğini oraya ekleyin.

## 3. Otomatik kayıt: neden yok

Cursor'un resmî kancaları (`~/.cursor/hooks.json`) konuşmayı okumaya yeter:
`beforeSubmitPrompt` istemi (`prompt`), `afterAgentResponse` yanıt metnini (`text`) verir.
Ancak kanca türleri yalnızca `command` (kabuk komutu) ve `prompt` (LLM değerlendirmesi)'dir;
Cursor'un kendi MCP bağlantısıyla (dolayısıyla OAuth oturumuyla) bir MCP aracı çağıran bir
kanca türü belgelenmemiştir. Bir komut kancası MINDCORE'a ancak ayrı bir anahtarla
yazabilirdi; tüm bağlantılar MCP/OAuth üzerinden olduğu için bu yol kullanılmıyor.

Cursor'un saklanan OAuth belirtecini okumak ya da `stop` kancasının `followup_message`
alanıyla her turdan sonra ajana kayıt yaptırmak belgelenmiş/uygun yollar değildir
(ikincisi her tura görünür bir kullanıcı mesajı ve ek bir model çağrısı ekler).

**Yapılacak:** Kurallar dosyası ajana önemli anlarda (karar, kök neden, proje kuralı ya da
"kaydet" dendiğinde) `save_memory` çağırmasını söyler. Bu, konuşmanın tamamını değil,
sonradan işe yarayacak özeti kaydeder. Cursor ileride MCP aracı çağıran bir kanca türü
eklerse Claude Code / Codex'teki `capture_messages` kurgusu buraya da taşınabilir.

## Kaynaklar

- MCP ve OAuth: <https://cursor.com/docs/context/mcp> (→ <https://docs.grok.com/build/agents-window/mcp>)
- Kurulum bağlantıları: <https://cursor.com/docs/mcp/install-links> (→ <https://docs.grok.com/build/agents-window/mcp/install-links>)
- Hooks: <https://cursor.com/docs/agent/hooks> (→ <https://docs.grok.com/build/agents-window/hooks>)
- Kurallar / AGENTS.md: <https://cursor.com/docs/context/rules> (→ <https://docs.grok.com/build/agents-window/rules>)
