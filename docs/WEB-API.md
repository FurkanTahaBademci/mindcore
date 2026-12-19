# Web paneli — kimlik ve yönetim API sözleşmesi

Web paneli (`apps/web`, React + Vite SPA) ile API (`apps/api`) arasındaki sözleşme.
Panel API ile **aynı alan adında** çalışır (`https://<alan>/` → SPA, `/v1/*`, `/mcp`, `/health` → API).

## Kimlik doğrulama: iki yol

| Yol | Kim kullanır | Nasıl |
|---|---|---|
| API anahtarı | Eklentiler, MCP, betikler | `Authorization: Bearer mc_…` (değişmedi) |
| Oturum çerezi | Web paneli | `mc_session` çerezi: `HttpOnly; SameSite=Strict; Path=/; Secure` (geliştirmede `SESSION_COOKIE_SECURE=false`) |

- Çerezle gelen **GET dışındaki** her istek `x-requested-with: mindcore-web` başlığı taşımalıdır; yoksa `403 csrf`.
  (Bearer anahtarıyla gelen isteklerde bu başlık aranmaz.)
- Oturum belirteci rastgele 32 bayttır; veritabanında yalnızca SHA-256 özeti tutulur. Ömür 30 gün, kayan.
- **Askıdaki (`suspended`) kullanıcının** çerezi de API anahtarları da (MCP dahil) `403 account_suspended` alır.
- `invited` durumundaki kullanıcı giriş yapamaz (şifresi yoktur).

## Hesap durumları

| status | Anlamı |
|---|---|
| `invited` | Admin davet etti, kullanıcı daveti henüz kabul etmedi (şifre yok) |
| `active` | Normal kullanım |
| `suspended` | Admin askıya aldı; hiçbir yoldan erişemez, verisi silinmez |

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
| POST | `/v1/auth/login` (kimliksiz) | `{ email, password }` | `200 { user }` + çerez. Hatalar: `401 invalid_credentials` (e-posta/şifre ayrımı yapılmaz), `403 account_suspended`, `429 rate_limited` |
| POST | `/v1/auth/logout` | — | `204`, çerez silinir, oturum iptal |
| GET | `/v1/auth/invitations/:token` (kimliksiz) | — | `200 { email, displayName, kind: "invite"\|"reset", expiresAt }`; geçersiz/kullanılmış/süresi dolmuş → `404 invitation_invalid` |
| POST | `/v1/auth/invitations/:token/accept` (kimliksiz) | `{ displayName?, password }` | `200 { user }` + çerez. Davet: kullanıcı `active` olur. Sıfırlama: şifre değişir, kullanıcının diğer oturumları iptal edilir |
| POST | `/v1/auth/password` | `{ currentPassword, newPassword }` | `204`; diğer oturumlar iptal |

Şifre kuralı: en az 10 karakter. Hash: Node `crypto.scrypt` (ek bağımlılık yok), sabit zamanlı karşılaştırma.
Giriş hız sınırı: IP + e-posta başına 15 dakikada 10 başarısız deneme.

## Yönetim uçları (`isAdmin` gerekir, yoksa `403 forbidden`)

| Metot | Yol | Gövde | Yanıt |
|---|---|---|---|
| GET | `/v1/admin/stats` | — | `{ users: { total, active, invited, suspended, admins }, orgs, projects, memories, apiKeys }` |
| GET | `/v1/admin/users` | — | `{ users: [User & { apiKeyCount, memoryCount }] }` |
| PATCH | `/v1/admin/users/:id` | `{ status?: "active"\|"suspended", isAdmin?: boolean, displayName?: string }` | `{ user }`. Kendini askıya alamaz / kendi admin yetkisini kaldıramaz; son admin korunur → `409 last_admin` / `400 self_action` |
| POST | `/v1/admin/invitations` | `{ email, displayName?, isAdmin?: boolean, orgId?: uuid }` | `201 { invitation: { id, email, kind, expiresAt }, url }`. `orgId` verilirse kabulde o org'a `member` olarak katılır, yoksa kişisel org açılır. Kullanıcı `invited` durumunda hemen oluşturulur. Zaten `active` olan e-posta → `409 conflict` |
| GET | `/v1/admin/invitations` | — | `{ invitations: [{ id, email, kind, createdAt, expiresAt, invitedBy: { id, displayName } }] }` (yalnızca bekleyenler) |
| DELETE | `/v1/admin/invitations/:id` | — | `204` (geri al) |
| POST | `/v1/admin/users/:id/reset-link` | — | `201 { url, expiresAt }` (şifre sıfırlama bağlantısı, 24 saat) |

Davet bağlantısı: `${PUBLIC_URL}/invite/<token>` (sıfırlama da aynı sayfayı kullanır, `kind` ile ayrılır).
Davet ömrü 7 gün, sıfırlama 24 saat; tek kullanımlık; belirtecin yalnızca SHA-256 özeti saklanır.
E-posta gönderimi yok: admin bağlantıyı panelden kopyalayıp iletir.

## Hata biçimi

Mevcut biçim korunur: `{ "error": "<kod>", "message": "<Türkçe açıklama>" }`.

## Yönetim CLI eklemeleri

```bash
mindcore-admin make-admin  --email a@b.com          # platform admini yap (ilk admin için)
mindcore-admin invite-link --email a@b.com [--admin] # davet/sıfırlama bağlantısı üret (kullanıcı yoksa davet eder)
```

## Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:5173` | Davet bağlantılarının kökü |
| `SESSION_COOKIE_SECURE` | `true` | Geliştirmede `false` |
| `TRUST_PROXY` | `false` | Caddy arkasında `true` (gerçek IP hız sınırı için) |
