# MINDCORE — Mimari ve Geliştirme Planı

> Durum: Faz 1 altyapısı kuruldu (kimlik, çok kullanıcılı yetki, hafıza kaydı, arama,
> seçici bağlam, MCP uç noktası, Claude Code eklentisi). Performans ve token tasarrufu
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

## 4. Veri akışları

**Kayıt (capture)**
`eklenti → POST /v1/memories/batch → yetki kontrolü → gizli bilgi maskeleme → token hesabı
→ (user, platform, sourceRef) ile tekilleştirme → memories`

**Bağlam (seçici aktarım)**
`get_context(query) → tam metin arama (görünür kayıtlar) → skor = ts_rank × zaman ağırlığı
→ token bütçesine paketleme → yanıt + retrieval_logs`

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

**MCP araçları:** `get_context`, `search_memory`, `get_memory`, `save_memory`, `list_projects`.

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
- Anlamsal arama: `memories.embedding vector(N)` migration'ı, `Embedder` arayüzü,
  arka plan işçisi (`apps/worker`), FTS + vektör sonuçlarının birleştirilmesi (RRF).
- Otomatik sınıflandırma: konu/teknoloji etiketleri, karar tespiti, `memory_links`.
- Oturum özetleme: uzun konuşmaları `summary` kaydına indirgeme (bağlamda önce özet).
- Codex, Cursor, Antigravity kayıt eklentileri (resmî genişletme belgelerine göre).
- Dosya sürümleri: `file` kayıtları için yol bazlı sürüm geçmişi.
- Davet akışı (e-posta), web paneli (kayıtları gör/sil, izinleri yönet).

### Faz 3 — Güvenlik, ölçek, ölçüm
- PostgreSQL Row Level Security ile ikinci savunma hattı.
- OAuth 2.1 (MCP yetkilendirme belirtimi) ile anahtarsız bağlantı.
- Kayıtların şifrelenmesi (org başına anahtar), saklama süresi ve tam silme (KVKK/GDPR).
- Kota ve hız sınırlama (org başına).
- Deney: aynı görevler için "tüm geçmiş" vs. "seçici bağlam" token ve doğruluk karşılaştırması;
  modele özgü tokenizer ile ölçüm (`estimateTokens` yerine).

## 7. Bilinen sınırlamalar
- `estimateTokens` ≈ karakter/4 tahminidir; ölçüm için gerçek tokenizer gerekir.
- `simple` FTS sözlüğü Türkçe kök bulma yapmaz ("kararlar" ≠ "karar"). Faz 2'de vektör
  arama bu açığı kapatacak; gerekirse `pg_trgm` eklenebilir.
- Üye ekleme yalnızca kayıtlı kullanıcılar için; kullanıcılar şimdilik `admin` CLI ile açılır.
- Kayıt kancası araç çağrılarını ve dosya değişikliklerini henüz göndermez.
- `retrieval_logs.project_tokens` yalnızca kayıt içeriklerini sayar; bağlamdaki kayıt başlıkları
  (tür, tarih, id) sayılmaz. Küçük projelerde gönderilen bağlam bu tabandan büyük çıkabilir.
  Deneyden önce karşılaştırma tabanı aynı biçimlendirmeyle hesaplanmalı.
- PGlite (`npm run db:lite`) tek oturumludur: yalnızca geliştirme ve test içindir, `PG_POOL_MAX=1` gerekir.
