# Web paneli — kimlik ve yönetim API sözleşmesi

Web paneli (`apps/web`, React + Vite SPA) ile API (`apps/api`) arasındaki sözleşme.
Panel API ile **aynı alan adında** çalışır (`https://<alan>/` → SPA, `/v1/*`, `/mcp`, `/health` → API).

## Kimlik doğrulama: iki yol

| Yol | Kim kullanır | Nasıl |
|---|---|---|
| API anahtarı | Eklentiler, MCP, betikler | `Authorization: Bearer mc_…` (değişmedi) |
| Oturum çerezi | Web paneli | Üretimde `__Host-mc_session` çerezi: `HttpOnly; SameSite=Strict; Path=/; Secure` (Domain yok). Yerel http geliştirmede (`SESSION_COOKIE_SECURE=false`) ad `mc_session`, Secure yok. Sunucu yalnızca yapılandırılmış adı okur. |

- Çerezle gelen **GET dışındaki** her istek `x-requested-with: mindcore-web` başlığı taşımalıdır; yoksa `403 csrf`.
  (Bearer anahtarıyla gelen isteklerde bu başlık aranmaz.)
- Oturum belirteci rastgele 32 bayttır; veritabanında yalnızca SHA-256 özeti tutulur. Ömür 30 gün, kayan.
- **Askıdaki (`suspended`) kullanıcının** API anahtarları ve MCP istekleri `403 account_suspended` alır.
  Askıya alma anında kullanıcının **tüm web oturumları ve MCP OAuth izinleri/belirteçleri iptal edilir**
  (yeniden etkinleştirilince yeniden giriş/bağlantı gerekir). API anahtarları iptal edilmez; askı kalkınca yeniden çalışır.
- **Hesap ve yetki yönetimi yalnızca web oturumuyla** yapılır: `/v1/admin/*`, `PATCH /v1/me`, `POST /v1/auth/password`,
  `POST /v1/api-keys` ve `DELETE /v1/api-keys/:id` Bearer (API anahtarı ya da OAuth belirteci) ile çağrılırsa
  `403 session_required` döner. Bearer ile diğer her şey (hafıza, bağlam, projeler, `GET /v1/me`, `GET /v1/api-keys`, MCP) çalışır.
- `invited` durumundaki kullanıcı giriş yapamaz (şifresi yoktur). `pending` / `rejected` kullanıcı da giriş yapamaz (bkz. "Kayıt ve onay").

## Hesap durumları

| status | Anlamı |
|---|---|
| `invited` | Admin davet etti, kullanıcı daveti henüz kabul etmedi (şifre yok) |
| `active` | Normal kullanım |
| `suspended` | Admin askıya aldı; hiçbir yoldan erişemez, verisi silinmez |
| `pending` | Kendisi kayıt oldu, yönetici onayı bekliyor (şifresi var, giriş yapamaz) |
| `rejected` | Başvurusu reddedildi; satır silinmez, aynı e-postayla yeniden başvurabilir |

Ayrıca platform yöneticisi bayrağı: `isAdmin: boolean` (org rollerinden bağımsız, tüm sistemi yönetir).

## Kullanıcı nesnesi (`/v1/me` içindeki `user` dahil her yerde)

```json
{ "id": "uuid", "email": "a@b.com", "displayName": "Ad", "status": "active",
  "isAdmin": true, "createdAt": "ISO", "lastLoginAt": "ISO|null" }
```

`GET /v1/me` hem Bearer hem çerezle çalışır; yanıtı `{ user, orgs, teams }` (mevcut biçim + yeni alanlar).

## Kimlik uçları (kimliksiz erişilebilir olanlar işaretli)

| Metot | Yol | Gövde | Yanıt |
|---|---|---|---|
| GET | `/v1/auth/config` (kimliksiz) | — | `200 { registrationMode: "approval"\|"invite" }` — panel kayıt ekranını buna göre gösterir/gizler |
| POST | `/v1/auth/register` (kimliksiz) | `{ email (≤254), displayName (1–120), password, note? (≤500) }` | Her durumda aynı: `202 { status: "pending", message }`. `400` doğrulama, `403 registration_closed` (davet modu), `413`, `429 rate_limited`. Bkz. "Kayıt ve onay" |
| POST | `/v1/auth/login` (kimliksiz) | `{ email (≤254), password (≤256) }` | `200 { user }` + çerez. Hatalar: `401 invalid_credentials` (e-posta/şifre ayrımı yapılmaz), `403 account_suspended`, `403 pending_approval` / `403 registration_rejected` (yalnızca şifre doğruysa), `429 rate_limited` |
| POST | `/v1/auth/logout` | — | `204`, çerez silinir, oturum iptal |
| GET | `/v1/auth/invitations/:token` (kimliksiz) | — | `200 { email, displayName, kind: "invite"\|"reset", expiresAt }`; geçersiz/kullanılmış/süresi dolmuş → `404 invitation_invalid`; `429 rate_limited` |
| POST | `/v1/auth/invitations/:token/accept` (kimliksiz) | `{ displayName?, password }` | `200 { user }` + çerez. Davet: kullanıcı `active` olur. Sıfırlama: şifre değişir; kullanıcının **tüm web oturumları, tüm API anahtarları ve tüm MCP OAuth izinleri** iptal edilir; `429 rate_limited` |
| POST | `/v1/auth/password` (yalnızca web oturumu) | `{ currentPassword, newPassword }` | `204`; diğer web oturumları iptal (API anahtarları ve OAuth izinleri korunur). `400` hatalı mevcut şifre, `403 session_required`, `429 rate_limited` |
| PATCH | `/v1/me` (yalnızca web oturumu) | `{ displayName (1–120) }` | `200 { user, orgs, teams }` (`GET /v1/me` ile aynı). Kişi yalnızca kendi adını değiştirir; baştaki/sondaki boşluk atılır, ardışık boşluklar teke iner. `400` boş, uzun ya da görünmez/kontrol/yazı yönü karakteri içeren ad, `403 session_required` |

Şifre kuralı: en az 10 karakter. Hash: Node `crypto.scrypt` (ek bağımlılık yok), sabit zamanlı karşılaştırma.
Aynı anda en fazla 4 scrypt çalışır; dolu olduğunda istek kuyruğa alınmaz, `429 rate_limited` döner.
Kimlik uçlarının gövdesi en fazla 16 KiB (aşılırsa `413`).

Hız sınırları (bellek içi, süreç başına; hepsi şifre özetinden önce kontrol edilir, aşılırsa `429 rate_limited`):

| Uç | Sınır |
|---|---|
| `POST /v1/auth/login` | IP başına dakikada 30 istek (e-postadan bağımsız) |
| `POST /v1/auth/login` | IP + e-posta başına 15 dakikada 10 başarısız deneme (başarılı giriş sıfırlar) |
| `POST /v1/auth/login` | E-posta başına 15 dakikada 30 başarısız deneme (dağıtık tahmine karşı; başarılı giriş sıfırlamaz) |
| `POST /v1/auth/password` | IP başına dakikada 10 istek; kullanıcı başına 15 dakikada 10 hatalı mevcut şifre |
| `GET /v1/auth/invitations/:token`, `POST …/accept` | IP başına dakikada 30 istek (ikisi ortak) |
| `POST /v1/auth/register` | IP başına saatte 10 istek; e-posta başına saatte 3 istek; onay bekleyen başvuru 500'e ulaşınca yeni kayıt geçici olarak `429` |

IP: `TRUST_PROXY=true` iken yalnızca geri döngüden (127.0.0.1 / ::1, yani aynı makinedeki Caddy) gelen
`X-Forwarded-For` değerine güvenilir; Caddy bu başlığı gerçek istemci IP'siyle (Cloudflare `CF-Connecting-IP`) ezer.

Loglar: istek URL'sindeki davet/sıfırlama belirteci (`/v1/auth/invitations/[gizli]`), `/oauth/*` yollarının
sorgu dizgisi ve diğer yollardaki `code`, `code_verifier`, `refresh_token`, `access_token`, `token`, `state`
vb. sorgu değerleri maskelenir; `authorization` ve `cookie` başlıkları yazılmaz.

## Yönetim uçları (`isAdmin` gerekir, yoksa `403 forbidden`; yalnızca web oturumu, yoksa `403 session_required`)

| Metot | Yol | Gövde | Yanıt |
|---|---|---|---|
| GET | `/v1/admin/stats` | — | `{ users: { total, active, invited, suspended, pending, rejected, admins }, orgs, projects, memories, apiKeys, oauthGrants, connectedUsers }` |
| GET | `/v1/admin/users` | — | `{ users: [User & { apiKeyCount, legacyApiKeyCount, memoryCount, oauthGrantCount, lastSeenAt }] }` (`lastSeenAt`: son giriş, web oturumu, OAuth izni ve API anahtarı kullanımının en yenisi) |
| PATCH | `/v1/admin/users/:id` | `{ status?: "active"\|"suspended", isAdmin?: boolean, displayName?: string }` | `{ user }`. `pending`/`rejected` hesabın durumu burada değişmez (`400`; onay uçlarını kullanın). Kendini askıya alamaz / kendi admin yetkisini kaldıramaz; son admin korunur (eşzamanlı isteklerde de: kilitli transaction) → `409 last_admin` / `400 self_action`. `status: "suspended"` kullanıcının web oturumlarını ve OAuth izinlerini hemen iptal eder |
| POST | `/v1/admin/invitations` | `{ email (≤254), displayName?, isAdmin?: boolean, orgId?: uuid }` | `201 { invitation: { id, email, kind, expiresAt }, url }`. `orgId` verilirse çağıran admin o org'un `owner`/`admin`'i olmalı (değilse ya da org yoksa `403 forbidden`); kabulde o org'a `member` olarak katılır, `orgId` yoksa kişisel org açılır. Kullanıcı `invited` durumunda hemen oluşturulur. Zaten `active` olan e-posta → `409 conflict` |
| GET | `/v1/admin/registrations` | — | `{ registrations: [{ id, email, displayName, status: "pending", note, createdAt, appliedAt, applicationCount, reviewedAt }] }` (yalnızca onay bekleyenler, en eski başvuru önce) |
| POST | `/v1/admin/registrations/:id/approve` | — | `200 { user }` (`pending` ya da `rejected` → `active`). Kişisel çalışma alanı onayda açılır; kullanıcı hemen giriş yapabilir. Uygun başvuru yoksa `404` |
| POST | `/v1/admin/registrations/:id/reject` | — | `200 { user }` (`pending` → `rejected`). Bekleyen başvuru yoksa `404` |
| GET | `/v1/admin/invitations` | — | `{ invitations: [{ id, email, kind, createdAt, expiresAt, invitedBy: { id, displayName } }] }` (yalnızca bekleyenler) |
| DELETE | `/v1/admin/invitations/:id` | — | `204` (geri al) |
| GET | `/v1/admin/connections?userId=&clientQuery=&cursor=` | — | `{ connections: [{ grantId, user: { id, email, displayName }, client: { clientId, name, verified, kind, redirectHost, redirectHosts, registeredAt }, scope, createdAt, lastUsedAt, refreshExpiresAt }], nextCursor, apiKeys: [{ id, user, name, keyPrefix, createdAt, lastUsedAt }] }`. Etkin OAuth izinleri, en yeni önce, sayfa 100; `apiKeys` (etkin eski anahtarlar) yalnızca ilk sayfada. `verified`: CIMD istemcisi. Belirteç değeri/özeti dönmez |
| DELETE | `/v1/admin/connections/:id` | — | `204`: herhangi bir kullanıcının iznini ve tüm belirteçlerini iptal eder (sunucu günlüğüne admin + izin kimliği yazılır). Etkin izin yoksa `404` |
| POST | `/v1/admin/users/:id/reset-link` | — | `201 { url, expiresAt }` (şifre sıfırlama bağlantısı, 24 saat). Hedef **başka bir admin** ise `403 forbidden` — admin sıfırlaması yalnızca sunucuda `mindcore-admin invite-link` ile yapılır |

Davet bağlantısı: `${PUBLIC_URL}/invite/<token>` (sıfırlama da aynı sayfayı kullanır, `kind` ile ayrılır).
Davet ömrü 7 gün, sıfırlama 24 saat; tek kullanımlık; belirtecin yalnızca SHA-256 özeti saklanır.
E-posta gönderimi yok: admin bağlantıyı panelden kopyalayıp iletir.

## Kayıt ve onay (`REGISTRATION_MODE`)

- `approval` (varsayılan): herkes panelin `/register` sayfasından başvurabilir. Hesap `pending` durumunda açılır;
  yönetici panelde **Onay bekleyenler** bölümünden onaylayınca `active` olur ve kullanıcı aynı şifreyle hemen giriş yapar.
  `invite`: `POST /v1/auth/register` `403 registration_closed` döner, panel kayıt bağlantılarını gizler; hesaplar yalnızca davetle açılır.
- **E-posta keşfine karşı:** kayıt yanıtı her durumda aynıdır (`202`), scrypt her durumda çalışır. E-posta zaten
  `active`/`suspended`/`invited`/`pending` bir hesaba aitse hiçbir şey değişmez (bekleyen başvurunun şifresi de değişmez).
  Durum (`pending_approval`, `registration_rejected`) yalnızca **doğru şifreyle** girişte açıklanır; yanlış şifre her zaman `401 invalid_credentials`.
- **Ret:** satır silinmez, `rejected` olarak kalır (yönetici aynı e-postanın tekrar tekrar başvurduğunu `applicationCount` ile görür).
  Kişi aynı e-postayla yeniden başvurabilir: durum `pending` olur, şifre/ad/not yenilenir, `applicationCount` artar.
  Yönetici reddettiği hesabı sonradan doğrudan da onaylayabilir.
- **Kişisel çalışma alanı** (org) başvuruda değil onayda açılır (spam başvurular boş org bırakmasın); davet kabulüyle aynı kural.
- **E-posta doğrulanmaz** (SMTP yok): biri başkasının e-postasıyla başvurabilir. Yönetici onaydan önce kimliği kendisi teyit etmelidir.
  Aynı nedenle, birisi e-postanızla önceden başvurmuşsa sizin başvurunuz o kaydı değiştirmez; yöneticiye başvurun.
- Kayıt gövdesi de 16 KiB ile sınırlıdır; şifre kuralı davet kabulüyle aynıdır (en az 10 karakter).

## Mevcut uçlarda değişiklik

- `POST /v1/orgs/:id/members` (org owner/admin, web oturumu) üye eklemez, davet açar (`docs/TEAMS.md`). Kullanıcı yoksa ya da etkin değilse (davetli/askıda) aynı yanıt
  `404 not_found` "Kullanıcı davet edilemedi" döner; e-postanın kayıtlı olup olmadığı yanıttan ayırt edilemez.
  Kişi zaten üyeyse `409 conflict` döner ve rolü değişmez; rol değişikliği `PATCH /v1/orgs/:id/members/:userId` iledir.
- Ortak çalışma uçları: `docs/TEAMS.md`, `docs/SHARING.md`, `docs/TASKS.md`.
- Eşleşmeyen rota: `404 { error: "not_found", message: "Bulunamadı" }`.

## Hata biçimi

Mevcut biçim korunur: `{ "error": "<kod>", "message": "<Türkçe açıklama>" }`.
Kimlikle ilgili kodlar: `unauthorized`, `invalid_credentials`, `csrf`, `account_suspended`, `session_required`,
`forbidden`, `rate_limited`, `invitation_invalid`, `last_admin`, `self_action`, `pending_approval`,
`registration_rejected`, `registration_closed`.

## Yönetim CLI eklemeleri

```bash
mindcore-admin make-admin  --email a@b.com          # platform admini yap (ilk admin için)
mindcore-admin invite-link --email a@b.com [--admin] # davet/sıfırlama bağlantısı üret (kullanıcı yoksa davet eder; admin hesapları için de çalışır)
```

## Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:5173` | Davet bağlantılarının kökü |
| `SESSION_COOKIE_SECURE` | `true` | `true`: çerez adı `__Host-mc_session` + Secure. Yerel http geliştirmede `false` (ad `mc_session`) |
| `TRUST_PROXY` | `false` | Caddy aynı makinede arkasındaysa `true`: yalnızca 127.0.0.1/::1'den gelen `X-Forwarded-For`'a güvenilir |
| `REGISTRATION_MODE` | `approval` | `approval`: kayıt açık, yönetici onayıyla giriş. `invite`: kayıt kapalı, yalnızca davet |
| `HOST` | `0.0.0.0` | Üretimde `127.0.0.1` (yalnızca Caddy erişsin; `.env`'de ayarlı) |
