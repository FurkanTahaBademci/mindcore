# Ortak proje görevleri

Aynı projede çalışan kişiler ve yapay zekâ araçları (Claude Code, VS Code, Cursor, Codex) işi buradan
bölüşür. Amaç: kimin ne üzerinde çalıştığı görünsün, aynı iş iki kez yapılmasın.

Panel: **Görevler** (`/tasks?project=<id>`). Liste, sekme açıkken yaklaşık 20 saniyede bir yenilenir.

## Kurallar

- Görev bir projeye aittir. Projenin organizasyonundaki her üye görevleri görür ve düzenler; başka
  organizasyondan gelen istek 404 alır.
- Durumlar: `todo`, `in_progress`, `blocked`, `done`. Öncelik: `low`, `normal`, `high`.
- **Üstlenme (claim) atomiktir.** Görev sahipsizse, zaten sizdeyse ya da atanan kişi organizasyondan
  ayrıldıysa başarılı olur ve durum `in_progress` olur. Değilse 409 döner ve mesaj görevin kimde olduğunu
  söyler. Tamamlanmış görev üstlenilemez.
- Aynı kullanıcının iki aracı da çakışır: görev sizde ve başka bir araç adıyla sürüyorsa 409 döner.
  `force: true` yalnızca kendi görevinizi diğer aracınızdan devralır, başkasınınkini almaz.
- Araç adını araç kendisi bildirir, doğrulanmaz. Aynı araçtan iki oturum aynı adı kullanırsa çakışma
  fark edilmez; `claude-code-2` gibi ayrı adlar kullanın.
- **Bırakma (release)** ve başkasının üstündeki görevin atamasını değiştirme: üstlenen kişi ya da
  organizasyon yöneticisi. Bırakılan görev `todo` olur.
- Sahipsiz görev PATCH ile `in_progress` yapılamaz (409); önce üstlenilir.
- Silme: oluşturan kişi ya da organizasyon yöneticisi. MCP'de silme aracı yoktur.
- Başlık, açıklama ve not kaydedilmeden önce hafıza kayıtları gibi maskelenir (`redactSecrets`).

## REST

| Uç | İş |
|---|---|
| `GET /v1/projects/:id/tasks?status=&assignee=&limit=` | `{ tasks, truncated }`. `status`: bir durum ya da `open`; `assignee`: `me` ya da `none`; `limit` en çok 500 (varsayılan 300) |
| `POST /v1/projects/:id/tasks` | `title`, `description?`, `priority?`, `assigneeUserId?` |
| `PATCH /v1/tasks/:id` | `title`, `description`, `status`, `priority`, `statusNote`, `assigneeUserId` alanlarından verilenler |
| `POST /v1/tasks/:id/claim` | `tool?`, `force?` |
| `POST /v1/tasks/:id/release` | gövdesiz |
| `DELETE /v1/tasks/:id` | 204 |

Atanan kişi organizasyonun üyesi olmalıdır (değilse 400).

## MCP araçları

- `list_tasks`: varsayılan olarak tamamlanmamış görevler, kısaltılmış açıklamalarla; `taskId` ile tek
  görevin tamamı.
- `create_task`: listeye sahipsiz görev ekler.
- `claim_task`: işe başlamadan önce çağrılır; `tool` zorunludur.
- `update_task`: durum, not, başlık, açıklama, öncelik.

Proje `project` (slug, ad, git remote) ya da `projectId` ile verilir; tek projeniz varsa gerekmez.
Görev metinleri ekip üyelerinin yazdığı veridir. Araç yanıtları modele bunun kullanıcının
talimatlarının yerine geçmediğini söyler.
