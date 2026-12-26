# Organizasyon üyeleri ve ekipler

Panelde **Ekip** (`/team`) sayfası. Kod: `apps/api/src/modules/teams`, `packages/db/src/repositories/org-admin.ts`.

## Kim ne yapabilir

| İşlem | Sahip | Org yöneticisi | Ekip sorumlusu | Üye |
|---|---|---|---|---|
| Organizasyon adını değiştirme | evet | evet | hayır | hayır |
| Üye davet etme, çıkarma, rol verme | evet | sahipler hariç | hayır | hayır |
| Sahip rolü verme, sahibi değiştirme veya çıkarma | evet | hayır | hayır | hayır |
| Ekip oluşturma ve silme | evet | evet | hayır | hayır |
| Ekip adını ve üyelerini yönetme | evet | evet | kendi ekibi | hayır |
| Üyeleri ve ekipleri görme, kendisi ayrılma | evet | evet | evet | evet |

Organizasyonun en az bir sahibi olur: tek sahip ayrılamaz, çıkarılamaz ve rolü düşürülemez (409).

## Davet ve onay

Kimse kendi onayı olmadan organizasyona alınamaz; davet eden de edilen de yönetici olsa kural aynıdır.
`POST /v1/orgs/:id/members` yalnızca davet açar. Kişi panelde kabul edene kadar üye değildir, kayıtları göremez,
ekibe eklenemez. E-posta gönderilmez; davet **Ekip** ve **Genel bakış** sayfalarında, menüde sayı rozetiyle görünür.

- Davetin süresi dolmaz; yöneticiler iptal edebilir. Kişi başına organizasyonda tek bekleyen davet olur (ikincisi 409).
- Davet edenin yetkisi kabul anında yeniden denetlenir: yetkisi alınmış ya da ayrılmışsa davet geçersizdir (409).
- İstisna: hesabı olmayan kişiye site yönetiminden gönderilen kayıt daveti. Kişi bağlantıyı açıp hesabını kurarak kabul eder.
- Zaten üye olan birini aynı organizasyonun bir ekibine eklemek ayrıca onay istemez.

## Uçlar

Değiştiren uçlar yalnızca web oturumuyla çalışır; API anahtarı ve MCP belirteci 403 `session_required` alır.

| Uç | Açıklama |
|---|---|
| `PATCH /v1/orgs/:id` `{name}` | Adı değiştirir: `{id, name, slug, role}`. |
| `POST /v1/orgs/:id/members` `{email, role}` | Davet eder: `{id, status: "invited", role}`. Zaten üye ya da davetliyse 409. |
| `GET /v1/orgs/:id/invites` | Bekleyen davetler (sahip/yönetici): `[{id, email, role, invitedBy, createdAt}]`. |
| `DELETE /v1/orgs/:id/invites/:inviteId` | Daveti iptal eder (204). |
| `GET /v1/me/invites` | Bana gelenler: `[{id, orgName, role, invitedBy: {displayName, email}, createdAt}]`. |
| `POST /v1/me/invites/:id/accept` | Kabul eder ve üye yapar: `{orgId, role}`. |
| `DELETE /v1/me/invites/:id` | Reddeder (204). |
| `PATCH /v1/orgs/:id/members/:userId` `{role}` | Rolü değiştirir: `{userId, role}`. |
| `DELETE /v1/orgs/:id/members/:userId` | Çıkarır ya da kişi kendisi ayrılır (204). |
| `GET /v1/teams/:id/members` | `[{id, email, displayName, status, role}]`. Organizasyon dışına 404. |
| `PATCH /v1/teams/:id` `{name}` | Adı değiştirir: `{id, orgId, name}`. Aynı ad varsa 409. |
| `DELETE /v1/teams/:id/members/:userId` | Çıkarır ya da kişi kendisi ayrılır (204). |
| `DELETE /v1/teams/:id` | Ekibi siler (204). |

Davet uçları ile `POST /v1/teams` ve `POST /v1/teams/:id/members` identity modülündedir; son ikisi API anahtarıyla da çalışır.

## Kayıtlara ne olur

- **Üye çıkınca** ekip üyelikleri de aynı işlemde silinir; yeniden eklenmek eski ekipleri geri getirmez.
  Paylaştığı kayıtlar organizasyonda kalır. Kişisel kayıtları silinmez ama yeniden eklenene kadar kendisi de göremez.
- **Ekip silinince** kayıtlar silinmez: ekip kapsamlı her kayıt sahibinin kişisel kaydı olur. Sahibi organizasyondan
  ayrılmışsa kaydı kimse göremez. Projelerin ekip bağı kalkar. İşlem geri alınamaz.
