# MINDCORE

Farklı yapay zekâ destekli geliştirme araçlarında (Claude Code, Codex, Cursor,
Antigravity) üretilen konuşma, kod ve kararları **kullanıcı denetiminde ortak bir
hafızada** toplayan ve MCP üzerinden yalnızca ilgili bağlamı geri sunan bulut sistemi.

Mimari, çok kullanıcılı model ve yol haritası: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Hızlı başlangıç

Gereksinimler: Node.js 22+, Docker.

```bash
npm install
cp .env.example .env
npm run db:up         # PostgreSQL (pgvector imajı)
npm run db:migrate    # şemayı uygula (API de açılışta uygular)

# İlk kullanıcı + kişisel org + API anahtarı
npm run admin -- create-user --email ali@ornek.com --name "Ali"

npm run dev           # http://localhost:8787
```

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

## Yapay zekâ araçlarına bağlama

MCP uç noktası: `http://localhost:8787/mcp` + `Authorization: Bearer <anahtar>`.
Claude Code için hazır eklenti: [plugins/claude-code](plugins/claude-code). Diğer
platformlar: [plugins/README.md](plugins/README.md).

## Komutlar

| Komut | Açıklama |
|---|---|
| `npm run dev` | API'yi izleme modunda başlatır |
| `npm run typecheck` | Tüm paketlerde tip denetimi |
| `npm test` | Birim testleri |
| `npm run admin -- create-user/create-key` | Kullanıcı ve anahtar yönetimi |
