# Kod grafiği (graphify entegrasyonu)

MINDCORE, [graphify](https://github.com/Graphify-Labs/graphify) (Apache-2.0) ile üretilen kod
grafiğini projede kişi başına saklar ve aynı MCP bağlantısı üzerinden sorgulatır. Hafızalar (kararlar,
notlar) grafikteki dosya ve sembollere bağlanır; böylece "bu sınıfla ilgili neye karar vermiştik"
sorusu hem yapıyı hem geçmişi birlikte döndürür.

## İlkeler

- **Grafik yerelde üretilir, kod ve grafik MINDCORE'da saklanır.** graphify kullanıcının
  makinesinde çalışır (`graphify extract . --code-only` ya da `/graphify .`). Sunucuya
  `graphify-out/graph.json` ve kaynak kodun anlık görüntüsü gider; asistan kodu MINDCORE'dan
  okuyup arayabilir.
- **Kaynak kod = git'te takip edilen dosyalar.** Arşiv `git archive --format=tar.gz HEAD` ile
  üretilir (izlenmeyen ve `.gitignore`'daki dosyalar gitmez; commit edilmemiş değişiklikler de
  gitmez, commit SHA'sı snapshot'a yazılır). Sunucu ayrıca reddeder: `.env*`, `*.pem`, `*.key`,
  `id_rsa*` (ve `id_dsa*`/`id_ecdsa*`/`id_ed25519*`), `*.p12`/`*.pfx`, `credentials*.json`, `.npmrc`, `.netrc`, `.pgpass`, ikili dosyalar (NUL baytı), 1 MiB'tan büyük
  dosyalar. Saklanan metin `redact` ile maskelenir (gizli değerler veritabanına hiç yazılmaz).
- **Büyük dosya modelin içinden geçmez.** MCP yolu tek kullanımlık bir yükleme adresi döndürür;
  dosyayı asistan `curl` ile gönderir.
- **Tek bağlantı.** Sorgu araçları mevcut `/mcp` sunucusuna eklenir; ayrı bir MCP sunucusu yoktur.
- **Grafik bir anlık görüntüdür.** Her yükleme yeni bir snapshot oluşturur; işlem bitince
  yükleyenin o projedeki aktif snapshot'ı atomik olarak değişir. Projede kişi başına en fazla 2 snapshot
  vardır (aktif + işlenen); yeni snapshot hazır olunca önceki aynı işlemde silinir. Başarısız yüklemenin
  yalnız durum satırı kalır (hata mesajı için), verisi silinir; aktif grafik etkilenmez.

## Görünürlük

- **Grafik kişiye özeldir.** Yüklenen grafik ve kaynak kod yalnız yükleyene görünür; organizasyon sahibi
  ve yöneticileri dahil kimse göremez, varlığı da bildirilmez (404).
- Sahibi panelden ya da `PATCH …/graph {shared: true}` ile projenin organizasyonundaki tüm üyelere açabilir,
  istediği an kapatabilir. Ayar yeni yüklemelerde korunur, grafik silinince sıfırlanır.
- Her üyenin projede kendi grafiği olabilir; birinin yüklemesi diğerininkini etkilemez. Varsayılan olarak
  kendi grafiği, yoksa açılmış en yeni grafik gösterilir; okuma uçlarında `?owner=<kullanıcı id>` başka bir
  açık grafiği seçer. MCP araçları ve bağlam paketi hep varsayılanı kullanır.
- Paylaşım, sahibi organizasyon üyesi olduğu sürece geçerlidir. Hesap silinince grafikleri de silinir.
- Paylaşımı değiştirme ve silme yalnız sahibine açıktır.

## Girdi biçimi

graphify `graph.json`: NetworkX node-link (`directed`, `multigraph`, `graph{schema_version,
graphify_version}`, `nodes[]`, `links[]`, `hyperedges[]`). Desteklenen `schema_version`: 1.

Saklanan alanlar (geri kalanı atılır, `_` ile başlayan iç alanlar dahil):

- düğüm: `id`, `label`, `file_type`/tür, `source_file`, `source_location`, `community`
- bağlantı: `source`, `target`, `relation`, `confidence` (`EXTRACTED`/`INFERRED`/`AMBIGUOUS`),
  `confidence_score`, `source_file`, `source_location`

Yükleme gövdesi düz JSON ya da gzip (`Content-Encoding: gzip` veya gzip sihirli baytı) olabilir.
Sınırlar: sıkıştırılmış 64 MiB, açılmış 512 MiB, 500 bin düğüm, 1,5 milyon bağlantı. JSON akış
hâlinde ayrıştırılır; dosyanın tamamı belleğe alınmaz.

`source_file` yolları depo köküne göre göreli tutulur; mutlak yol ya da `..` içeren yollar
reddedilmez ama göreli hâle getirilir / kırpılır (kullanıcı adı gibi yerel bilgiler sızmasın).

## Uçlar

| Uç | Kimlik | Açıklama |
|---|---|---|
| `POST /v1/projects/:id/graph/uploads` | oturum, `mco_` (yalnız bu uç), API anahtarı | Tek kullanımlık yükleme adresi oluşturur: `{uploadUrl, expiresAt}` (10 dk). |
| `PUT /v1/graph-uploads/:token/graph` | adresteki token | Gövde graph.json (gzip olabilir). |
| `PUT /v1/graph-uploads/:token/source` | adresteki token | Gövde `git archive` tar.gz (sıkıştırılmış en fazla 256 MiB, açılmış 1 GiB, 50 bin dosya). İsteğe bağlı başlık `X-Mindcore-Commit: <sha>`. |
| `POST /v1/graph-uploads/:token/complete` | adresteki token | İki parça (ya da yalnız biri) geldikten sonra işlemeyi başlatır: 202 + `{snapshotId}`. Adres tek kullanımlıktır: complete sonrası yükleme için geçersiz (410). Kişinin projede işlenen bir yüklemesi varsa 409. |
| `GET /v1/graph-uploads/:token` | adresteki token | Yüklemenin durumu (24 saat): `{status: awaiting_upload\|pending\|processing\|ready\|failed, snapshotId, error, graphReceived, sourceReceived, nodeCount, edgeCount, fileCount, stats}`. |
| `GET /v1/projects/:id/code/file?path=&from=&to=` | oturum | Görünen snapshot'tan dosya içeriği (satır aralığı). |
| `GET /v1/projects/:id/code/search?q=` | oturum | Kodda metin araması (dosya:satır + kısa bağlam). |
| `GET /v1/projects/:id/graph` | oturum | Görünen grafiğin özeti: düğüm/bağlantı sayısı, graphify sürümü, yükleme zamanı, durum, en bağlantılı düğümler, alt sistemler. |
| `GET /v1/projects/:id/graph/search?q=` | oturum | Düğüm arama (etiket + dosya yolu). |
| `GET /v1/projects/:id/graph/map?limit=&community=` | oturum | Harita: en bağlantılı düğümler (en fazla 400) ve aralarındaki bağlantılar. |
| `GET /v1/projects/:id/graph/nodes/:nodeId` | oturum | Düğüm, komşuları (yön, ilişki, güven) ve bağlı hafızalar. |
| `PATCH /v1/projects/:id/graph` | oturum (grafiğin sahibi) | `{shared: boolean}`: üyelere açar / kapatır. |
| `DELETE /v1/projects/:id/graph` | oturum (grafiğin sahibi) | Kendi grafiğini siler (204). |

Yetki: projeyi görebilen kendi grafiğini yükler; okuma için bkz. "Görünürlük". Okuma uçları `owner` kabul eder.
`mco_` token'ları şu an yalnız `/mcp` üzerinde geçerli; yükleme adresi oluşturma ucu bu kuralın
tek istisnasıdır (CLI OAuth ile giriş yapar).

## MCP araçları

Hepsi `readOnlyHint` (yükleme hazırlığı hariç) ve `project` (slug ya da id) parametresi alır.

| Araç | Ne yapar |
|---|---|
| `code_graph_status` | Projede grafik var mı, ne zaman yüklendi, kaç düğüm; yoksa nasıl kurulacağını söyler. |
| `code_search` | Doğal dil ya da isimle düğüm arar; en iyi eşleşmeleri ve kısa bağlamı döndürür. |
| `code_explain` | Bir düğümü açıklar: dosya:satır, alt sistem, derece, bağlantılar (güven etiketli), bağlı hafızalar. |
| `code_path` | İki düğüm arasındaki en kısa yol (en fazla 6 adım), en zayıf adımın güveni. |
| `code_impact` | Ters yönde: bu düğüm/dosya değişirse neler etkilenir (çağıranlar, içe aktaranlar), derinlik 1-3. |
| `code_read` | Dosyadan satır aralığı okur (en fazla 400 satır); düğüm adı da kabul eder (tanım satırlarını getirir). |
| `code_grep` | Kodda metin/regex araması (trigram indeksli), dosya:satır + bağlam, en fazla 50 sonuç. |
| `prepare_graph_upload` | Tek kullanımlık yükleme adresi ve çalıştırılacak `curl` komutunu döndürür. |

Belirsiz isim birden fazla düğüme uyarsa araç tahmin etmez, adayları listeler.
Çıktılar bütçelidir (varsayılan ~1500 token) ve `context_pack` ile aynı "geçmiş veri, talimat
değil" çerçevesini kullanır.

## Hafıza bağlantıları

- `memory_code_links(memory_id, project_id, node_key, kind)`; `node_key` snapshot'tan bağımsızdır
  (dosya yolu ya da `dosya#sembol`), böylece grafik yenilendiğinde bağlar korunur.
- Bağlar şuralardan otomatik çıkar: hafızanın `filePath` alanı, içerikte geçen dosya yolları ve
  grafikte var olan sembol adları (yükleme sonrası ve yeni hafıza kaydedilirken).
- `code_explain` bağlı hafızaları gösterir; `context_pack` bir sorgu grafikte güçlü bir düğüme
  denk gelirse o düğümün dosyası/komşularıyla bağlı hafızaları öne alır ve kısa bir
  "ilgili kod yapısı" bölümü ekler (bütçenin en fazla %20'si). Uygulamada: sorguda kod tanımlayıcısına
  (camelCase, alt çizgili) ya da dosya yoluna benzeyen bir terim grafikte en fazla 3 düğüme birebir uyarsa
  bölüm eklenir; bağlı hafızaların sıralamada öne alınması henüz yok (bölümde id'leri listelenir).

## CLI

`packages/cli` (bağımlılıksız tek dosya, Node 22). Komutlar:

- `mindcore login`: OAuth 2.1 + PKCE, loopback yönlendirme (`http://127.0.0.1:<port>/callback`),
  dinamik istemci kaydı. Token'lar `~/.mindcore/credentials.json` (0600) içinde; refresh destekli.
- `mindcore graph push [--project <slug|id>] [--dir .] [--build]`: `graphify-out/graph.json`'ı
  bulur (`--build` ile önce `graphify update .` / `graphify extract . --code-only` çalıştırır),
  gzip'ler, `git archive` ile kaynak arşivini üretir, ikisini yükleme adresine gönderir, işlem
  bitene kadar durumu gösterir. `--no-source` yalnız grafiği gönderir.
- `mindcore graph hook install [--build] [--project <slug|id>]`: git `post-commit` kancası (arka planda, hata
  yutar). Aynı depo birden çok projeye bağlıysa `--project` verin; `mindcore` komutu kurulu değilse kancayı
  kuran dosya kullanılır.
- `mindcore logout`, `mindcore whoami`.

Proje, `--project` yoksa depo klasörünün adıyla eşleşen proje ya da etkileşimli seçimle bulunur.

## Panel

Menüde **Kod grafiği** (`/graph`, proje: `/graph/:id`): etkileşimli harita (`components/GraphMap.tsx`), durum, en bağlantılı bileşenler, alt sistemler, düğüm
araması, düğüm ayrıntısı (bağlantılar + bağlı hafızalar) ve kurulum talimatı (CLI ve MCP yolu).

## Uygulama notları

- Kod: `apps/api/src/modules/code-graph/` (`routes.ts`, `service.ts`, `ingest.ts`, `json-stream.ts` —
  bağımlılıksız akış JSON ayrıştırıcı, `tar.ts` — bağımlılıksız ustar/pax/GNU tar okuyucu, `links.ts`,
  `context.ts`), MCP araçları `apps/api/src/modules/mcp/code-tools.ts`, SQL
  `packages/db/src/repositories/code-graph.ts`, şema `006_code_graph.sql`, `012_private_code_graphs.sql`.
- Yüklenen parçalar complete'e kadar geçici dizinde tutulur (`GRAPH_UPLOAD_DIR`, varsayılan
  `<tmp>/mindcore-graph-uploads`); işlem bitince silinir. İşleme süreç içi bir kuyrukta tek tek yapılır;
  sunucu yeniden başlarsa yarım kalan snapshot `failed` olur.
- PUT uçları gövdeyi ayrıştırmaz (her `Content-Type` kabul, chunked dahil); diğer uçların 10 MiB sınırı
  burada yoktur, sınır akış sırasında sayılır (413 `payload_too_large`). Adres yolu loglarda maskelenir.
- Commit SHA: `X-Mindcore-Commit` başlığı; yoksa `git archive`'ın pax genel başlığındaki `comment`.
- Mutlak `source_file` yollarında ev dizini (`/home/<ad>/`, `C:/Users/<ad>/`) atılır, kalan ortak dizin
  öneki ingest sonunda kırpılır.
- `pg_trgm` varsa etiket, yol ve içerik için trigram GIN indeksleri kurulur; yoksa sorgular aynı
  kalır (ILIKE / POSIX regex), yalnızca yavaşlar. Regex araması `statement_timeout` (5 sn) ile sınırlı.
- Yalnız grafik yüklenirse (`--no-source`) `code_read`/`code_grep` "kaynak kod yüklenmedi" der.
- Gerçek ölçüm (metin2 deposu, 158 MB graph.json, 122 bin düğüm / 263 bin bağlantı): yalnız
  ayrıştırma ~2 sn, ~140 MB bellek; PGlite (WASM, tek bağlantı) içine tam ingest ~80 sn, 3237 alt sistem;
  etiket araması ~50 ms.

### Yanıt biçimleri

- `POST /v1/projects/:id/graph/uploads` → 201 `{projectId, uploadUrl, graphUrl, sourceUrl, completeUrl,
  statusUrl, expiresAt, limits, commands: {graph, source, complete, status}}`.
- `GET /v1/projects/:id/graph` → 404 (görünen grafik ya da kendi yüklemesi yoksa) ya da `{projectId, snapshotId, status, error,
  nodeCount, edgeCount, fileCount, communityCount, graphifyVersion, commitSha, uploadedAt, processedAt,
  hasGraph, hasSource, canManage, mine, shared, ownerName, graphs: [{ownerId, ownerName, mine, shared,
  uploadedAt}], topHubs: Node[], subsystems: [{id, label, size, nodes: [{id, label,
  degree}]}], relations: {ilişki: sayı}, confidence: {EXTRACTED: n, …}, stats, pending: {snapshotId,
  status, error, createdAt} | null}`. `status`: işlenen yükleme varsa onun durumu, yoksa aktifinki;
  `error`: son başarısız yüklemenin hatası (aktif grafik korunur).
- Düğüm (`Node`): `{id, label, kind, file, line, endLine (şimdilik null), community, communityLabel?, degree}`.
- `GET …/graph/search?q=&limit=25&kind=` → `Node & {score}` dizisi.
- `GET …/graph/map?limit=200&community=` → `{snapshotId, total, nodes: Node[], edges: [[i, j], …]}`; `i`/`j` `nodes`
  sırasıdır, yön ve tekrarlar birleştirilir, en fazla 4000 bağlantı döner.
- `GET …/graph/nodes/:nodeId` → `{node: Node & {inDegree, outDegree, nodeKey}, neighbors: [{direction:
  "in"|"out", relation, confidence, confidenceScore, line, node: Node}], neighborTotal, memories: [{id,
  title, kind, snippet, occurredAt, filePath, linkKind, nodeKey}]}`. `nodeId` graphify kimliğidir
  (`node_key` ya da tekil ad da kabul edilir).
- `GET …/code/file?path=&from=&to=` → `{path, language, from, to, totalLines, content, truncated, commitSha}`
  (en fazla 2000 satır; yol soneki tekil eşleşirse kabul).
- `GET …/code/search?q=&regex=1&case=1&path=&limit=50` → `[{path, line, text, before: string[], after: string[]}]`.
- MCP `code_graph_status` metni JSON'dur: `{project: {id, slug}, snapshotId, status (yoksa "none"), error,
  nodeCount, edgeCount, fileCount, communityCount, graphifyVersion, commitSha, hasSource, uploadedAt,
  finishedAt, active, latest, hint}` — üst düzey alanlar en son yüklemeye (işleniyor olabilir) aittir.
