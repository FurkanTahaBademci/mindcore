# Organizasyon üyeleri ve ekipler

Panelde **Ekip** (`/team`) sayfası. Kod: `apps/api/src/modules/teams`, `packages/db/src/repositories/org-admin.ts`.

## Kim ne yapabilir

| İşlem | Sahip | Org yöneticisi | Ekip sorumlusu | Üye |
|---|---|---|---|---|
| Organizasyon adını değiştirme | evet | evet | hayır | hayır |
| Üye ekleme, çıkarma, rol verme | evet | sahipler hariç | hayır | hayır |
| Sahip rolü verme, sahibi değiştirme veya çıkarma | evet | hayır | hayır | hayır |
| Ekip oluşturma ve silme | evet | evet | hayır | hayır |
| Ekip adını ve üyelerini yönetme | evet | evet | kendi ekibi | hayır |
| Üyeleri ve ekipleri görme, kendisi ayrılma | evet | evet | evet | evet |

Organizasyonun en az bir sahibi olur: tek sahip ayrılamaz, çıkarılamaz ve rolü düşürülemez (409).

## Uçlar

Değiştiren uçlar yalnızca web oturumuyla çalışır; API anahtarı ve MCP belirteci 403 `session_required` alır.

| Uç | Açıklama |
|---|---|
| `PATCH /v1/orgs/:id` `{name}` | Adı değiştirir: `{id, name, slug, role}`. |
| `PATCH /v1/orgs/:id/members/:userId` `{role}` | Rolü değiştirir: `{userId, role}`. |
| `DELETE /v1/orgs/:id/members/:userId` | Çıkarır ya da kişi kendisi ayrılır (204). |
| `GET /v1/teams/:id/members` | `[{id, email, displayName, status, role}]`. Organizasyon dışına 404. |
| `PATCH /v1/teams/:id` `{name}` | Adı değiştirir: `{id, orgId, name}`. Aynı ad varsa 409. |
| `DELETE /v1/teams/:id/members/:userId` | Çıkarır ya da kişi kendisi ayrılır (204). |
| `DELETE /v1/teams/:id` | Ekibi siler (204). |

Üye ve ekip ekleme uçları (`POST /v1/orgs/:id/members`, `POST /v1/teams`, `POST /v1/teams/:id/members`) identity modülündedir.

## Kayıtlara ne olur

- **Üye çıkınca** ekip üyelikleri de aynı işlemde silinir; yeniden eklenmek eski ekipleri geri getirmez.
  Paylaştığı kayıtlar organizasyonda kalır. Kişisel kayıtları silinmez ama yeniden eklenene kadar kendisi de göremez.
- **Ekip silinince** kayıtlar silinmez: ekip kapsamlı her kayıt sahibinin kişisel kaydı olur. Sahibi organizasyondan
  ayrılmışsa kaydı kimse göremez. Projelerin ekip bağı kalkar. İşlem geri alınamaz.
