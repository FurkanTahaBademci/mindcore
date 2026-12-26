# Tek tıkla MCP bağlantısı (OAuth 2.1)

Amaç: kullanıcı yapay zekâ aracına yalnızca `https://<alan>/mcp` adresini verir; araç tarayıcıyı açar,
kullanıcı MINDCORE panelinde **Bağla** der, bağlantı kurulur. API anahtarı kopyalamak gerekmez
(API anahtarları betikler ve kayıt kancaları için kalır).

MCP yetkilendirme belirtimine (2025-06-18) uyulur: OAuth 2.1 + PKCE (S256), RFC 8414 yetkilendirme sunucusu
üst verisi, RFC 9728 korunan kaynak üst verisi, RFC 7591 dinamik istemci kaydı, RFC 8707 `resource` parametresi.
Yetkilendirme sunucusu ve kaynak sunucusu aynı uygulamadır (`apps/api`).

## Yönlendirme (Caddy)

`/.well-known/oauth-protected-resource*`, `/.well-known/oauth-authorization-server*`, `/oauth/*` → API.
`/connect/*` → SPA (onay ekranı).

## Keşif

| Yol | İçerik |
|---|---|
| GET `/.well-known/oauth-protected-resource` (ve `/.well-known/oauth-protected-resource/mcp`) | `{ resource: "<PUBLIC_URL>/mcp", authorization_servers: ["<PUBLIC_URL>"], bearer_methods_supported: ["header"], scopes_supported: ["mcp"] }` |
| GET `/.well-known/oauth-authorization-server` | `issuer`, `authorization_endpoint: <PUBLIC_URL>/oauth/authorize`, `token_endpoint: /oauth/token`, `registration_endpoint: /oauth/register`, `revocation_endpoint: /oauth/revoke`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, `scopes_supported: ["mcp"]` |

`/mcp` kimliksiz istekte `401` + `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource", scope="mcp"` döner
(belirteç gönderilmiş ama geçersiz/süresi dolmuşsa başa `error="invalid_token"` eklenir).

Yetkilendirme sunucusu üst verisinde ayrıca `authorization_response_iss_parameter_supported: true` vardır (RFC 9207):
onay/ret yönlendirmelerine ve yönlendirilen hatalara `iss=<PUBLIC_URL>` eklenir. Ayrıca
`client_id_metadata_document_supported: true` ilan edilir: istemci, `client_id` olarak bir https adresi
(Client ID Metadata Document, CIMD) verebilir; bkz. [CIMD](#client-id-metadata-documents-cimd). DCR aynen sürer.
Keşif, kayıt, belirteç ve iptal uçlarında `Access-Control-Allow-Origin: *` vardır (tarayıcıda çalışan istemciler
için; bu uçlar çerez kullanmaz). `/oauth/authorize`, `/v1/*` ve `/mcp`'de CORS yoktur.

## Akış

1. **Kayıt** — POST `/oauth/register` (kimliksiz, IP başına hız sınırlı): yalnızca genel istemciler
   (`token_endpoint_auth_method` ne istenirse istensin `"none"` olarak kaydedilir ve yanıtta öyle döner; RFC 7591 §3.2.1). IP başına saatte 60 kayıt. `redirect_uris`: `https://…`, geri döngü (`http://127.0.0.1:*`, `http://localhost:*`)
   veya özel şema (`cursor://`, `vscode://`, `claude://` gibi). Yanıt RFC 7591: `client_id`, `client_name`, `redirect_uris`, …
2. **Yetki isteği** — GET `/oauth/authorize?response_type=code&client_id&redirect_uri&code_challenge&code_challenge_method=S256&state&scope&resource`
   API parametreleri doğrular (istemci var, redirect_uri birebir kayıtlı — geri döngü `http` adreslerinde yalnızca port serbest,
   RFC 8252 §7.3 —, PKCE S256 zorunlu, `resource` verilmişse `<PUBLIC_URL>/mcp`; şema/host büyük-küçük harfi ve sondaki `/` yok sayılır,
   `<PUBLIC_URL>` kökü de kabul edilir, belirteç yine `/mcp` için verilir). Tanınmayan kapsamlar yok sayılır, verilen kapsam her zaman `mcp`.
   Geçersiz `client_id`/`redirect_uri` → hata sayfası (yönlendirme YOK). Diğer hatalar → `redirect_uri?error=…&state=…`.
   Geçerliyse 10 dakikalık bekleyen istek oluşturur ve `302 → /connect/<requestId>` yapar.
3. **Onay (SPA `/connect/:id`)** — oturum yoksa `/login?next=/connect/:id`. Sonra:
   - GET `/v1/oauth/requests/:id` (çerez) → `{ id, client: { name, uri? }, verified, clientIdHost?, redirectHost, scopes: ["mcp"], expiresAt }` · yoksa/süresi dolmuşsa `404 oauth_request_invalid`
   - POST `/v1/oauth/requests/:id/approve` (çerez + CSRF başlığı) → `{ redirectUrl }` (`code` + `state` eklenmiş)
   - POST `/v1/oauth/requests/:id/deny` → `{ redirectUrl }` (`error=access_denied`)
   SPA `window.location.assign(redirectUrl)` yapar. Onay isteği yalnızca onu açan kullanıcıya bağlanır (ilk GET'te).
4. **Belirteç** — POST `/oauth/token` (form-urlencoded ve JSON kabul):
   - `grant_type=authorization_code`: `code`, `client_id`, `code_verifier` (PKCE doğrulama), isteğe bağlı `redirect_uri` (verilirse yetki isteğindekiyle
     birebir aynı olmalı) ve `resource`. Kod tek kullanımlık, 60 sn ömürlü; ikinci kullanımda o koddan verilmiş izin iptal edilir.
     `client_id`, `Authorization: Basic` başlığından da okunur (gizli anahtar yok sayılır).
   - `grant_type=refresh_token`: dönüşümlü (rotation); eski yenileme belirteci kullanılırsa tüm izin (grant) iptal edilir.
   - Yanıt: `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope: "mcp" }`. Hatalar RFC 6749 biçiminde.
     `Cache-Control: no-store`. IP başına 10 dakikada 60 başarısız istekten sonra `429` (başarılı istekler sayılmaz).
5. **Kullanım** — `Authorization: Bearer mco_…` yalnızca `/mcp` için geçerlidir (REST `/v1/*` için değil). Askıdaki kullanıcıda `403`.
6. **İptal** — POST `/oauth/revoke` (RFC 7009): `token`, isteğe bağlı `token_type_hint`, `client_id`. Her zaman `200`
   (bilinmeyen belirteç dahil). Erişim belirteci yalnızca kendisini, yenileme belirteci tüm bağlantıyı (izni) iptal eder.

Etkin izin (kullanıcı, istemci) başına tektir; aynı istemci yeniden onaylanırsa mevcut izne yeni belirteçler eklenir.
Hesap askıya alınınca veya şifre sıfırlanınca tüm izinler iptal edilir (`revokeAllOAuthGrantsForUser`, `packages/db/src/repositories/oauth.ts`).

Belirteçler: erişim `mco_…` (1 saat), yenileme `mcr_…` (90 gün); veritabanında yalnızca SHA-256 özeti.

`resource` (RFC 8707) hem `/oauth/authorize`'da hem `/oauth/token`'da isteğe bağlıdır; verilmezse belirteç
`<PUBLIC_URL>/mcp` için verilir (Antigravity `resource`'u yalnızca CIMD akışında gönderir; DCR'de göndermez).

## Client ID Metadata Documents (CIMD)

draft-ietf-oauth-client-id-metadata-document (MCP 2025-11-25 ve sonrası). `client_id` `https://` ile başlıyorsa
(DCR kimlikleri her zaman `mcc_` ile başlar) `/oauth/authorize` belgeyi sunucu tarafında alır (`apps/api/src/lib/cimd.ts`):

- **Adres:** yalnızca `https`, port yalnızca 443, kullanıcı bilgisi / parça (`#`) / nokta bölümleri yok, yol bileşeni
  zorunlu, ana bilgisayar IP değil tam nitelikli alan adı, adres normal biçimiyle birebir aynı.
- **SSRF koruması:** alan adı çözülür; dönen adreslerden **herhangi biri** özel, geri döngü, bağlantı yerel
  (169.254.169.254 dahil), CGNAT, çoklu yayın, belgeleme ya da ayrılmış bloklardaysa reddedilir. IPv6'da yalnızca
  küresel unicast (`2000::/3`, Teredo/6to4/belgeleme hariç) kabul edilir; `::1`, `fc00::/7`, `fe80::/10`,
  IPv4-eşlemeli `::ffff:…` ve NAT64 reddedilir. Bağlantı denetlenen adrese **sabitlenir** (Node yeniden çözümlemez;
  TLS SNI ve sertifika yine alan adıyla doğrulanır). Yönlendirmeler izlenmez, 5 sn zaman aşımı, en fazla 5 KiB,
  yalnızca `application/json`, ortam vekil ayarları kullanılmaz (`agent: false`).
- **Belge:** `client_id` adresle birebir aynı; `redirect_uris` 1-10 adres ve DCR ile aynı kurallar
  (`redirectUriProblem`); `token_endpoint_auth_method` yoksa ya da `none`; `client_secret` yok; `grant_types`
  `authorization_code`, `response_types` `code` içermeli. Belgedeki diğer türler (ör. VS Code'un `device_code`'u)
  yok sayılır ve verilmez. `client_name` yoksa alan adı gösterilir.
- **Önbellek:** bellek içi LRU (500 belge), ömür `Cache-Control: max-age` ile [5 dk, 24 sa] aralığında
  (yoksa 1 sa; `no-store`/`no-cache` → 5 dk). Aynı adres için eşzamanlı alımlar birleşir.
- **Hız sınırı:** önbellekte olmayan alım için alan adı başına 10 dakikada 20, toplamda 300 (başarısızlar da sayılır).
- **Kayıt:** belge `oauth_clients`'a `kind = 'cimd'` olarak yazılır/güncellenir (migration `008_oauth_cimd.sql`);
  izin, kod ve belirteçler DCR istemcileriyle aynı tablolar üzerinden işler. Bir DCR kaydının üzerine yazılmaz.
- **Hata:** belge alınamaz ya da geçersizse yönlendirme yapılmaz, HTML hata sayfası döner (redirect_uri henüz doğrulanmamıştır).
- **Onay ekranı:** GET `/v1/oauth/requests/:id` yanıtında `verified: true` ve `clientIdHost` (ör. `antigravity.google`)
  bulunur; panel "Doğrulanmış alan adı" rozeti gösterir. DCR istemcilerinde `verified: false` ve ad istemcinin kendi beyanıdır.

Testler: `apps/api/src/lib/cimd.test.ts` (SSRF, doğrulama, önbellek), `apps/api/src/oauth-antigravity.test.ts` (uçtan uca).

## Google Antigravity notları

- Keşif: `/.well-known/oauth-protected-resource` (`resource` = MCP adresi) → `authorization_servers[0]` →
  `/.well-known/oauth-authorization-server`.
- İstemci kimliği önceliği: elle `oauth.clientId` → CIMD (yerel Uygulama/CLI/IDE ≥ 2.6.0,
  `https://antigravity.google/oauth/client-metadata.json`, geri dönüş `https://antigravity.google/oauth-callback`)
  → DCR (`client_name` "Google Antigravity"; Remote Agents'ta "Google Antigravity Remote", geri dönüş
  `https://antigravity.google.com/oauth/callback`).
- Kod elle yapıştırılır: onaydan sonra tarayıcı Antigravity'nin https sayfasına `code`, `state`, `iss` ile döner;
  kullanıcı kodu IDE/Uygulama/CLI'daki iletişim kutusuna yapıştırır. Kod 60 sn geçerlidir.
- Kullanıcı adımları ve eklenti paketi: `plugins/antigravity/README.md`.

## Bağlı uygulamalar (panel)

| Metot | Yol | Yanıt |
|---|---|---|
| GET | `/v1/oauth/grants` | `{ grants: [{ id, client: { name }, createdAt, lastUsedAt }] }` (yalnızca kendi izinleri) |
| DELETE | `/v1/oauth/grants/:id` | `204` — o istemcinin tüm belirteçleri iptal |

## Panelde tek tıkla kurulum düğmeleri

- **Cursor**: resmî MCP kurulum derin bağlantısı (biçimi Cursor belgelerinden doğrulanmalı), yapılandırma `{ "url": "<PUBLIC_URL>/mcp" }`.
- **VS Code**: `vscode:mcp/install?…` bağlantısı, `{ "name": "mindcore", "type": "http", "url": "<PUBLIC_URL>/mcp" }`. VS Code CIMD belgesi
  yayımlar (`https://vscode.dev/oauth/client-metadata.json`); adımlar ve sorun giderme: `plugins/vscode/README.md`.
- **Claude Code**: kopyalanacak komut `claude mcp add --transport http mindcore <PUBLIC_URL>/mcp` (ardından `/mcp` ile tarayıcıda onay).
- **Antigravity**: `agy mcp add --type http mindcore <PUBLIC_URL>/mcp` ya da `mcp_config.json`
  (`{ "mcpServers": { "mindcore": { "serverUrl": "<PUBLIC_URL>/mcp" } } }`); IDE/Uygulama/CLI sekmeleri ve kod yapıştırma adımı.
  Özel MCP sunucusu eklemek için belgelenmiş bir derin bağlantı yok.
- **Claude (web/masaüstü), diğerleri**: "Özel bağlayıcı ekle" → URL'yi yapıştır.
