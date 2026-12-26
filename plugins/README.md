# Platform eklentileri

| Platform | Bağlantı (MCP + OAuth) | Açık kayıt (`save_memory`) | Otomatik kayıt | Belge |
|---|---|---|---|---|
| Claude Code | Eklenti `.mcp.json` ya da `claude mcp add`, onay `/mcp` | Var | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`), proje başına | [claude-code](./claude-code/README.md) |
| OpenAI Codex | `~/.codex/config.toml`, onay `codex mcp login` | Var | Var — `mcp_tool` kancaları (`UserPromptSubmit`, `Stop`), proje başına | [codex](./codex/README.md) |
| Cursor | `.cursor/mcp.json` ya da kurulum bağlantısı | Var | Yok — kancalar MCP aracı çağıramaz; kurallarla `save_memory` | [cursor](./cursor/README.md) |
| Google Antigravity | `agy mcp add --type http mindcore …` ya da eklenti/`mcp_config.json`, onay IDE/Uygulama/CLI (kod yapıştırılır) | Var | Yok — kancalar yalnızca kabuk komutu; kurallarla `save_memory` | [antigravity](./antigravity/README.md) |
| VS Code (Copilot) | Kurulum bağlantısı ya da `mcp.json`, onay tarayıcıda | Var | Yok — talimat dosyasıyla `save_memory` | [vscode](./vscode/README.md) |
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

## Kod grafiği

MINDCORE, [graphify](https://github.com/Graphify-Labs/graphify) ile **sizin makinenizde** üretilen
kod grafiğini ve kaynak kodun anlık görüntüsünü proje başına saklar. Asistan aynı MCP bağlantısıyla
kodu yapısıyla birlikte sorgular (`code_search`, `code_explain`, `code_path`, `code_impact`,
`code_read`, `code_grep`); grafikteki dosya ve semboller hafızalara bağlanır, böylece "bu sınıfla
ilgili neye karar vermiştik" sorusu hem kodu hem geçmişi döndürür. Ayrıntılar: `docs/CODE-GRAPH.md`.

Grafiği üretmek için graphify'ı bir kez kurun:

```bash
uv tool install graphifyy        # ya da: pipx install graphifyy
graphify extract . --code-only   # ilk kez; sonrasında: graphify update .
```

### Yol 1 — CLI (önerilen)

```bash
mindcore login                  # tarayıcıda "Bağla" (OAuth); kimlik ~/.mindcore/credentials.json
mindcore graph push --build     # grafiği üret/güncelle, gzip'le, kaynakla birlikte yükle
mindcore graph hook install     # isteğe bağlı: her commit'ten sonra arka planda yükle
```

- Proje, depo klasörünün adıyla (ya da `origin` adresiyle) eşleşen MINDCORE projesidir; eşleşmezse
  sorulur ya da `--project <slug>` verilir.
- `--no-source` yalnız grafiği gönderir; asistan o zaman `code_read` / `code_grep` kullanamaz.
- Kanca commit'i hiçbir zaman bozmaz ve var olan `post-commit` kancanızı korur; çıktısı
  `.git/mindcore-push.log` dosyasına yazılır. Kaldırmak için `mindcore graph hook uninstall`.
- CLI bağımlılıksız tek bir dosyadır (`packages/cli`, Node 22): `npm run build -w @mindcore/cli`
  → `packages/cli/dist/mindcore.mjs`.

### Yol 2 — MCP (CLI kurmadan)

Asistandan "kod grafiğini MINDCORE'a yükle" isteyin. Asistan grafiği graphify ile yerelde üretir,
`prepare_graph_upload` aracından tek kullanımlık (10 dakikalık) bir yükleme adresi alır ve aracın
döndürdüğü `curl` komutlarını çalıştırır. Dosyalar modelin içinden geçmez; graph.json ya da kaynak
kod hiçbir zaman araç çağrısına yapıştırılmaz.

### Ne gönderilir

- **Yalnızca git'te takip edilen ve commit edilmiş dosyalar** (`git archive HEAD`). İzlenmeyen,
  `.gitignore`'daki ve commit edilmemiş değişiklikler gitmez; commit SHA'sı snapshot'a yazılır.
- Sunucu ayrıca reddeder: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `*.p12`/`*.pfx`, `credentials*.json`,
  ikili dosyalar ve 1 MiB'tan büyük dosyalar. Kalan metindeki gizli değerler maskelenir.
- Her yükleme yeni bir snapshot'tır; işleme bitince projenin grafiği tek seferde değişir.
  Grafiğin durumunu panelde proje sayfasındaki "Kod grafiği" bölümünden görebilirsiniz.
