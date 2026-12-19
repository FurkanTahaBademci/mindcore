# MINDCORE — Mimari ve Geliştirme Planı

> Durum: Faz 1 tamamlandı (kimlik, çok kullanıcılı yetki, hafıza kaydı, arama, seçici bağlam,
> MCP uç noktası, Claude Code eklentisi). Faz 2'den anlamsal (hibrit) arama eklendi. Performans ve token tasarrufu
> **henüz ölçülmedi**; ölçüm altyapısı (`retrieval_logs`) hazır.

## 1. Genel bakış

```
 ┌──────────────┐ ┌──────────┐ ┌──────────┐ ┌─────────────┐
 │ Claude Code  │ │  Codex   │ │  Cursor  │ │ Antigravity │   ← yapay zekâ araçları
 └──┬────────┬──┘ └────┬─────┘ └────┬─────┘ └──────┬──────┘
    │capture │MCP      │MCP         │MCP           │MCP
    │(hook)  │         │            │              │
    ▼        ▼         ▼            ▼              ▼
 ┌──────────────────────────────────────────────────────────┐
 │  apps/api  (Fastify)                                     │
 │  ┌────────────┐  ┌──────────────────────────────────────┐│
 │  │ auth hook  │→ │ modüller: identity · projects ·      ││
 │  │ Bearer key │  │           memory · mcp (/mcp)        ││
 │  └────────────┘  └──────────────────────────────────────┘│
 └───────────────┬──────────────────────────────────────────┘
                 │ @mindcore/db (repository'ler, migration)
                 ▼
 ┌──────────────────────────────────────────────────────────┐
 │ PostgreSQL 17 (+pgvector hazır)                          │
 │ users · organizations · teams · projects · sessions      │
 │ memories (FTS) · memory_links · api_keys · retrieval_logs│
 └──────────────────────────────────────────────────────────┘
```

## 2. Depo yapısı (modüler monorepo)

| Yol | Sorumluluk | Bağımlılık |
|---|---|---|
| `packages/core` | Alan modeli: zod şemaları, yetki kuralları, hata tipleri, token tahmini, gizli bilgi maskeleme, bağlam paketleme. **Altyapıdan bağımsız**, saf TypeScript. | zod |
| `packages/db` | PostgreSQL bağlantısı, SQL migration'lar, repository fonksiyonları. Görünürlük kuralı SQL'de tek yerde (`VISIBLE`). | core, pg |
| `apps/api` | HTTP + MCP sunucusu. Her özellik `src/modules/<ad>/{routes,service}.ts`. `server.ts` modül listesini kaydeder. | core, db, fastify, MCP SDK |
| `plugins/<platform>` | Platforma özgü eklentiler. Yalnızca HTTP sözleşmesine bağlıdır, sunucu koduna değil. | — |
| `docs/` | Mimari, plan, karar kayıtları. | — |

**Kurallar**
- Bağımlılık yönü: `plugins → (HTTP) → apps → packages/db → packages/core`. Ters yön yasak.
- Yetki kararları yalnızca servis katmanında, `AccessContext` üzerinden verilir. Rotalar
  sadece doğrular (zod) ve servisi çağırır. MCP araçları da aynı servisleri kullanır.
- Yeni özellik = yeni modül (`modules/<ad>`) + gerekiyorsa yeni migration (`00N_*.sql`).

## 3. Çok kullanıcılı (multi-tenant) model

```
Organization ─┬─< OrgMember >── User ──< ApiKey (cihaz başına)
              ├─< Team ─< TeamMember >── User
              └─< Project (opsiyonel team_id)
                    └─< Session (platform + external_id)
Memory: org_id, owner_user_id, project_id?, team_id?, scope
```

- **Kiracı sınırı organizasyondur.** Her kullanıcının en az bir org'u vardır (kişisel
  çalışma alanı da bir org'dur). Bir kullanıcı birden çok org'a üye olabilir.
- **Roller**: org → `owner | admin | member`; ekip → `maintainer | member`.
- **Kayıt kapsamı (`scope`)**:

| scope | Kim görür | Kim yazar |
|---|---|---|
| `personal` | Yalnızca sahibi | Org üyesi |
| `team` | Ekip üyeleri | Ekip üyesi |
| `org` | Tüm org üyeleri | Org üyesi |

- Silme: yalnızca kaydın sahibi (yumuşak silme, `deleted_at`).
- Projeler org'a aittir; org üyeleri projeyi görür, ama içindeki kişisel kayıtları göremez.
- Kimlik doğrulama: cihaz/eklenti başına `mc_…` API anahtarı; DB'de yalnızca SHA-256 özeti.
  Web paneli `mc_session` oturum çereziyle çalışır (HttpOnly, SameSite=Strict, 30 gün kayan;
  çerezle gelen GET dışı isteklerde `x-requested-with: mindcore-web` zorunlu). Ayrıntılar: `docs/WEB-API.md`.
- Hesap durumu: `invited | active | suspended`; askıdaki hesap her yoldan (çerez, anahtar, MCP) `403` alır.
  Platform yöneticisi (`users.is_admin`) org rollerinden bağımsızdır; en az bir etkin admin korunur.

## 4. Veri akışları

**Kayıt (capture)**
`eklenti → POST /v1/memories/batch → yetki kontrolü → gizli bilgi maskeleme → token hesabı
→ (user, platform, sourceRef) ile tekilleştirme → memories`

**Vektörleştirme (arka plan)**
`yeni kayıt → işçi uyanır → başlık + yol + içerik ~400 karakterlik örtüşen parçalara bölünür
→ gömme modeli → memory_embeddings (model etiketiyle) → embedding_state`

**Bağlam (seçici aktarım)**
`get_context(query) → [kelime araması ∥ anlamsal arama] (yalnızca görünür kayıtlar)
→ RRF ile birleştirme → token bütçesine paketleme → yanıt + retrieval_logs`

`retrieval_logs` her istekte şunları tutar: aday sayısı/tokenı, gönderilen token,
projedeki tüm görünür hafızanın tokenı (karşılaştırma tabanı), gecikme. Araştırma
sorusu bu tablodan ölçülecektir.

## 5. API özeti

| Metot | Yol | Açıklama |
|---|---|---|
| GET | `/health` | Sağlık (kimliksiz) |
| GET | `/v1/me` | Kullanıcı, org'lar, ekipler |
| POST | `/v1/orgs` | Org oluştur (oluşturan owner) |
| GET/POST | `/v1/orgs/:id/members` | Üyeleri listele / ekle (admin) |
| GET | `/v1/orgs/:id/teams` | Ekipler |
| POST | `/v1/teams`, `/v1/teams/:id/members` | Ekip oluştur / üye ekle |
| GET/POST/DELETE | `/v1/api-keys` | Anahtar yönetimi |
| GET/POST | `/v1/projects`, GET `/v1/projects/:id` | Projeler |
| POST | `/v1/memories/batch` | Toplu kayıt (eklenti sözleşmesi) |
| POST | `/v1/memories/search` | Arama |
| GET | `/v1/memories`, `/v1/memories/:id` | Son kayıtlar / tek kayıt |
| DELETE | `/v1/memories/:id` | Sil (sahip) |
| POST | `/v1/context` | Token bütçeli bağlam |
| GET | `/v1/stats/retrieval` | Ölçüm özeti |
| POST | `/mcp` | MCP Streamable HTTP (durumsuz) |
| POST | `/v1/auth/login` | E-posta + şifre ile giriş, oturum çerezi (kimliksiz, hız sınırlı) |
| POST | `/v1/auth/logout`, `/v1/auth/password` | Çıkış / şifre değiştir (diğer oturumlar kapanır) |
| GET/POST | `/v1/auth/invitations/:token[/accept]` | Davet / sıfırlama bağlantısı (kimliksiz, tek kullanımlık) |
| GET | `/v1/admin/stats`, `/v1/admin/users` | Platform yönetimi (`isAdmin`) |
| PATCH | `/v1/admin/users/:id` | Durum (askıya al), admin bayrağı, ad |
| GET/POST/DELETE | `/v1/admin/invitations` | Davet oluştur / listele / geri al |
| POST | `/v1/admin/users/:id/reset-link` | Şifre sıfırlama bağlantısı (24 saat) |
| GET | `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | OAuth keşif belgeleri (RFC 9728 / 8414; kimliksiz, CORS `*`) |
| POST | `/oauth/register`, `/oauth/token`, `/oauth/revoke` | Dinamik istemci kaydı, belirteç, iptal (kimliksiz, IP başına hız sınırlı) |
| GET | `/oauth/authorize` | Yetki isteği → `302 /connect/:id` (SPA onay ekranı) |
| GET/POST | `/v1/oauth/requests/:id[/approve\|/deny]` | Onay ekranı (yalnızca web oturumu) |
| GET/DELETE | `/v1/oauth/grants[/:id]` | Bağlı uygulamalar / bağlantıyı kes (yalnızca web oturumu) |

**MCP araçları:** `get_context`, `search_memory`, `get_memory`, `save_memory`, `list_projects`,
`capture_messages` (yalnızca istemci kayıt kancaları için; metin çıktısı `{}`, sayılar `structuredContent`'te).

### Tek tıkla MCP bağlantısı (OAuth 2.1)
Sözleşme: [MCP-OAUTH.md](MCP-OAUTH.md). API hem yetkilendirme hem kaynak sunucusudur (`modules/oauth`,
`lib/oauth-tokens.ts`, `repositories/oauth.ts`, migration `004_oauth.sql`). Kimliksiz `/mcp` isteği
`401 + WWW-Authenticate: Bearer resource_metadata=…` alır; istemci keşif → dinamik kayıt → PKCE (S256) ile
tarayıcıda panel onayı → `mco_` erişim (1 saat) / `mcr_` yenileme (90 gün, dönüşümlü; eski belirteç yeniden
kullanılırsa izin tümden iptal) belirteçleri. `mco_` yalnızca `/mcp`'de geçerlidir, `/v1/*`'da 401. Onay ve
bağlantı yönetimi yalnızca çerez oturumuyla yapılır. Hesap askıya alınınca veya şifre sıfırlanınca
`revokeAllOAuthGrantsForUser` tüm bağlantıları kapatır. Kod/belirteçlerin yalnızca SHA-256 özeti saklanır.

Ek uç: `GET /v1/embeddings/status` (kullanıcının kayıtlarının vektörleştirme durumu).
Arama ve bağlam istekleri `mode` alır: `hybrid` (varsayılan), `keyword`, `semantic`.

## 5.1 Anlamsal arama

| Konu | Karar |
|---|---|
| Sağlayıcı | `Embedder` arayüzü (`packages/core`). `local` (transformers.js, ONNX), `openai` (OpenAI uyumlu uç), `none`. |
| Varsayılan model | `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384 boyut). Aşağıdaki ölçümle seçildi. |
| Depolama | `memory_embeddings(memory_id, model, chunk_index, vector)`. Boyut sabit değil; model değişince eski vektörler bozulmaz, yeni model için yeniden üretilir. |
| Parçalama | ~400 karakter, 80 örtüşme, kayıt başına en fazla 16 parça (MiniLM girdi sınırı 128 token). Skor = en benzer parça. |
| Birleştirme | Reciprocal Rank Fusion (k=60): ts_rank ile kosinüs aynı ölçekte olmadığı için yalnızca sıra kullanılır. |
| Eşik | Model başına en düşük benzerlik (MiniLM: 0.15); konu dışı sorgular boş döner. |
| Kelime araması | Soru etkisiz kelimelerden (küçük TR/EN listesi, `packages/core/src/search-terms.ts`) arındırılır, terimler **OR** ile aranır; çok terim eşleşen kayıt `ts_rank_cd` ile öne çıkar. ≥4 harfli kelimeler önek olarak aranır, 5 harften uzunlar 5 harfe kesilir (`kararları` → `karar:*`): Türkçe ekler için kaba kök yerine geçer. tsquery yalnızca temizlenmiş terimlerden kurulur. Migration gerekmez (sorgu tarafı). |
| Dayanıklılık | Sağlayıcı hata verirse arama kelime aramasına düşer (`mode: "keyword"` döner). İşçi başarısız kayıtları üstel geri çekilmeyle 6 kez dener. |
| Yetki | Vektör sorgusu aynı `VISIBLE` filtresini kullanır. |

**Model seçimi (küçük ön ölçüm).** 8 kayıt, 10 Türkçe/İngilizce soru:

| Model | Boyut | İlk sırada doğru | MRR | Doğru–yanlış farkı |
|---|---|---|---|---|
| multilingual-e5-small | 384 | 5/10 | 0.67 | −0.004 |
| multilingual-e5-base | 768 | 7/10 | 0.80 | 0.011 |
| **paraphrase-multilingual-MiniLM-L12-v2** | 384 | 7/10 | 0.81 | **0.130** |

**Canlı sistemde arama modları** (aynı veri, PGlite + gerçek model, 5 sonuç):

| Mod | İlk sırada doğru | İlk 3'te doğru | MRR | Sonuçsuz soru | Konu dışı sorguya sonuç |
|---|---|---|---|---|---|
| keyword (eski: AND) | 0/10 | 0/10 | 0.00 | 10/10 | 0 |
| semantic | 7/10 | 9/10 | 0.81 | 0/10 | 0 |
| hybrid | 7/10 | 9/10 | 0.81 | 0/10 | 0 |

Bu tablo kelime araması OR'a geçmeden önce alındı; o veri seti depoda yok, yeni kelime araması
onunla yeniden ölçülmedi.

**Kelime araması: AND → OR + etkisiz kelime + önek** (ayrı, depoda duran veri:
`packages/db/src/repositories/memories.test.ts`; 8 kayıt, 10 TR/EN doğal dil sorusu, 2 konu dışı sorgu,
yalnızca kelime modu, 5 sonuç):

| Kelime araması | İlk sırada doğru | İlk 3'te doğru | MRR | Sonuçsuz soru | Konu dışı sorguya sonuç |
|---|---|---|---|---|---|
| Eski (`websearch_to_tsquery`, AND) | 0/10 | 0/10 | 0.00 | 10/10 | 0 |
| OR, önek yok | 6/10 | 7/10 | 0.65 | 3/10 | 0 |
| OR + önek (kesme yok) | 7/10 | 8/10 | 0.75 | 2/10 | 0 |
| **OR + önek, 5 harfe kesme (seçilen)** | 8/10 | 9/10 | 0.85 | 1/10 | 0 |
| OR + önek, 4 harfe kesme | 9/10 | 10/10 | 0.95 | 0/10 | 0 |

4 harf daha yüksek çıktı ama fark tek soruda ("şifreler nasıl gizleniyor" → `gizl:*` başlıktaki
"Gizli"ye tesadüfen değdi) ve gürültüyü artırıyor (ör. "plan" → "planned"); 10 soruluk bir sette
buna göre ayar yapmak aşırı uyum olurdu, 5 seçildi. Kalan ıska eş anlamlı (şifre/parola) sorusu:
kelime araması bunu çözemez, anlamsal arama içindir. Bu set küçük ve geliştirici tarafından
yazılmıştır; yalnızca davranışın doğru yönde olduğunu gösterir.

> Bu, sistemin çalıştığını gösteren bir duman testidir; araştırma sonucu değildir. Veri seti
> çok küçüktür ve geliştirici tarafından yazılmıştır. Rapor için gerçek proje geçmişinden,
> bağımsız etiketlenmiş bir değerlendirme seti gerekir.

## 6. Yol haritası

### Faz 1 — Çekirdek prototip (bu sürüm)
- [x] Monorepo, PostgreSQL şeması, migration çalıştırıcı
- [x] Org / ekip / proje / API anahtarı; rol tabanlı yetki
- [x] Kayıt, tekilleştirme, gizli bilgi maskeleme
- [x] Tam metin arama + token bütçeli bağlam paketleme
- [x] MCP uç noktası (HTTP) ve 5 araç
- [x] Claude Code eklentisi (MCP + opt-in kayıt kancası)
- [x] Ölçüm tablosu (`retrieval_logs`)
- [x] Entegrasyon testleri (çok kullanıcılı yetki, MCP, Claude Code kancası; PGlite veya gerçek Postgres)
- [ ] İlk kullanıcı testi: tek kullanıcı, iki platform (Claude Code + Cursor MCP)

### Faz 2 — Arama kalitesi ve çoklu platform
- [x] Anlamsal arama: `Embedder` arayüzü, yerel/OpenAI sağlayıcılar, arka plan işçisi, RRF ile hibrit arama.
- [x] Kelime araması doğal dil sorularında AND yüzünden boş dönüyordu: terimler OR ile aranıyor,
  etkisiz kelimeler atılıyor, Türkçe ekler için önek eşleşmesi var (küçük sette ilk sırada 0/10 → 8/10, §5.1).
- [ ] İşçiyi ayrı süreç olarak çalıştırma (`apps/worker`, `EMBEDDING_WORKER=off` ile API'den ayırma).
- Otomatik sınıflandırma: konu/teknoloji etiketleri, karar tespiti, `memory_links`.
- Oturum özetleme: uzun konuşmaları `summary` kaydına indirgeme (bağlamda önce özet).
- Codex, Cursor, Antigravity kayıt eklentileri (resmî genişletme belgelerine göre).
- Dosya sürümleri: `file` kayıtları için yol bazlı sürüm geçmişi.
- Davet akışı (e-posta), web paneli (kayıtları gör/sil, izinleri yönet).

### Faz 3 — Güvenlik, ölçek, ölçüm
- PostgreSQL Row Level Security ile ikinci savunma hattı.
- [x] OAuth 2.1 (MCP yetkilendirme belirtimi) ile anahtarsız bağlantı (tek tıkla, `docs/MCP-OAUTH.md`).
- Kayıtların şifrelenmesi (org başına anahtar), saklama süresi ve tam silme (KVKK/GDPR).
- Kota ve hız sınırlama (org başına).
- Deney: aynı görevler için "tüm geçmiş" vs. "seçici bağlam" token ve doğruluk karşılaştırması;
  modele özgü tokenizer ile ölçüm (`estimateTokens` yerine).

## 7. Bilinen sınırlamalar
- `estimateTokens` ≈ karakter/4 tahminidir; ölçüm için gerçek tokenizer gerekir.
- `simple` FTS sözlüğü Türkçe kök bulma yapmaz. Sorgu tarafında 5 harfe kesilmiş önek eşleşmesi
  ("kararlar" → `karar:*`) bunu kabaca kapatır ama kök değildir: kısa köklerde ıskalar, uzun
  kelimelerde fazladan eşleşir ("kullanıyoruz" → `kulla:*` "kullanıcı"yı da bulur). Eş anlamlılar
  (şifre/parola) için anlamsal arama gerekir.
- Vektör araması tam taramadır (indeks yok). Prototip ölçeğinde yeterli; büyük veride model
  başına HNSW ifade indeksi ve pgvector `iterative_scan` gerekir (Faz 3).
- 0.15 eşiği gevşektir: konu dışı soruları eler ama zayıf ilgili kayıtlar da bağlama girer.
  Bütçe dolana kadar marjinal kayıt eklememek için bağlam paketlemede ayrı bir eşik düşünülmeli.
- Kayıt başına 16 parça sınırı: ~6000 karakterden uzun içeriğin sonu vektörlenmez (kelime
  aramasında yine bulunur). Uzun kayıtlar için özetleme planlanıyor.
- Vektörler kayıt metninden türetilir; kayıt silinince (yumuşak silme) arama dışında kalır, kalıcı
  silmede `ON DELETE CASCADE` ile silinir.
- Üye ekleme yalnızca kayıtlı kullanıcılar için. Yeni kullanıcılar yalnızca davetle gelir (panel veya
  `admin invite-link`); e-posta gönderimi yok, bağlantıyı admin elle iletir.
- Giriş hız sınırı (IP + e-posta, 15 dakikada 10 başarısız deneme) bellek içidir ve **süreç başınadır**:
  yeniden başlatmada sıfırlanır, birden çok API örneğinde örnek başına uygulanır. Ters vekil arkasında
  gerçek IP için `TRUST_PROXY=true` gerekir.
- Kayıt kancası araç çağrılarını ve dosya değişikliklerini henüz göndermez.
- OAuth: yalnızca dinamik istemci kaydı (DCR) var; Client ID Metadata Documents (MCP 2026-07-28'in önerdiği,
  DCR'yi kullanımdan kaldırdığı yöntem) desteklenmiyor ve üst veride ilan edilmiyor — istemciler DCR'ye düşer.
  Kayıt/belirteç hız sınırları da bellek içi ve süreç başınadır. Hiç kullanılmamış kayıtlı istemciler silinmez.
- `retrieval_logs.project_tokens` yalnızca kayıt içeriklerini sayar; bağlamdaki kayıt başlıkları
  (tür, tarih, id) sayılmaz. Küçük projelerde gönderilen bağlam bu tabandan büyük çıkabilir.
  Deneyden önce karşılaştırma tabanı aynı biçimlendirmeyle hesaplanmalı.
- PGlite (`npm run db:lite`) tek oturumludur: yalnızca geliştirme ve test içindir, `PG_POOL_MAX=1` gerekir.
