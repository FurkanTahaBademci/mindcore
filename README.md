# MINDCORE

Farklı yapay zekâ destekli geliştirme araçlarında (Claude Code, Codex, Cursor,
Antigravity) üretilen konuşma, kod ve kararları **kullanıcı denetiminde ortak bir
hafızada** toplayan ve MCP üzerinden yalnızca ilgili bağlamı geri sunan bulut sistemi.

Mimari, çok kullanıcılı model ve yol haritası: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Hızlı başlangıç

Gereksinimler: Node.js 22+ ve Docker (ya da Docker olmadan gömülü PGlite, aşağıda).

```bash
npm install
cp .env.example .env
npm run db:up         # PostgreSQL (pgvector imajı)
npm run db:migrate    # şemayı uygula (API de açılışta uygular)

# İlk kullanıcı + kişisel org + API anahtarı
npm run admin -- create-user --email ali@ornek.com --name "Ali"

npm run dev           # http://localhost:8787
```

Anlamsal arama varsayılan olarak açıktır (`EMBEDDING_PROVIDER=local`). İlk açılışta çok dilli
model (~120 MB) indirilir; vektörler arka planda üretilir. Durum: `GET /v1/embeddings/status`.
Kapatmak için `EMBEDDING_PROVIDER=none`; OpenAI uyumlu bir uç için `.env.example` dosyasına bakın.

```bash
KEY=mc_...   # create-user çıktısındaki apiKey

curl -s localhost:8787/v1/me -H "authorization: Bearer $KEY"

curl -s localhost:8787/v1/projects -H "authorization: Bearer $KEY" \
  -H "content-type: application/json" \
  -d '{"orgId":"<org id>","name":"Demo","slug":"demo"}'

curl -s localhost:8787/v1/memories/batch -H "authorization: Bearer $KEY" \
  -H "content-type: application/json" \
  -d '{"orgId":"<org id>","projectId":"<proje id>","platform":"api",
       "items":[{"kind":"decision","title":"Veritabanı seçimi",
                 "content":"PostgreSQL seçildi çünkü FTS ve pgvector aynı yerde."}]}'

curl -s localhost:8787/v1/context -H "authorization: Bearer $KEY" \
  -H "content-type: application/json" \
  -d '{"query":"veritabanı","tokenBudget":500}'
```

### Kendi bilgisayarında tek komutla

```bash
npm install && npm run local    # http://localhost:8787; Docker ve .env gerekmez
```

Yerel ve bulut arasında geçiş, veri klasörü ve sınırlar: [docs/LOCAL.md](docs/LOCAL.md).

### Geliştirme: Docker olmadan (PGlite)

```bash
npm run db:lite       # gömülü PostgreSQL, 127.0.0.1:5432, veri .pglite/ içinde
# .env içinde: DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres
#              PG_POOL_MAX=1
```

Yalnızca geliştirme içindir; tek bir Postgres oturumu paylaşılır.

## Yapay zekâ araçlarına bağlama

MCP uç noktası: `http://localhost:8787/mcp` + `Authorization: Bearer <anahtar>`.
Claude Code için hazır eklenti: [plugins/claude-code](plugins/claude-code). Diğer
platformlar: [plugins/README.md](plugins/README.md).

## Komutlar

| Komut | Açıklama |
|---|---|
| `npm run dev` | API'yi izleme modunda başlatır |
| `npm run typecheck` | Tüm paketlerde tip denetimi |
| `npm test` | Birim + entegrasyon testleri (Docker gerekmez; `TEST_DATABASE_URL` verilirse gerçek Postgres kullanılır) |
| `npm run admin -- create-user/create-key` | Kullanıcı ve anahtar yönetimi |

## Web paneli

`apps/web`: React + Vite ile yazılmış panel (giriş, MCP ile tek tıkla bağlantı ve OAuth onay ekranı, kurulum rehberi, hafıza arama, projeler,
hesap ve yönetim). API ile aynı alan adında sunulur; oturum çerezle tutulur. Kayıt yalnızca davetle yapılır
(`npm run admin -- invite-link --email ...` ya da paneldeki Yönetim sayfası). Sözleşme: [docs/WEB-API.md](docs/WEB-API.md).

```bash
npm run dev           # API, http://localhost:8787
npm run web:dev       # panel, http://localhost:5173 (/v1, /mcp, /health API'ye yönlendirilir)
npm run web:build     # statik dosyalar: apps/web/dist
```

Üretimde `apps/web/dist` statik olarak sunulur; bilinmeyen yollar `index.html`'e düşmeli (SPA), `/v1/*`, `/mcp`
ve `/health` API'ye yönlendirilmelidir.
