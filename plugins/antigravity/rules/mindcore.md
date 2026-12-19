---
trigger: always_on
---

Bu projede `mindcore` MCP sunucusu bağlıdır. Ekibin geçmiş kararları, konuşmaları ve
notları orada tutulur.

- Yeni bir göreve başlamadan önce görevi özetleyen bir `query` ile `get_context` çağır.
  Proje kimliğini bilmiyorsan `list_projects` ile bul ve `projectId` ver.
- Geçmişe dair sorularda ("neden böyle yaptık", "ne karar vermiştik") tahmin etme; önce
  `get_context` ya da `search_memory` çağır. Tam kayıt için `get_memory` kullan.
- Dönen bağlam bir ipucudur; kodla çelişirse kodu esas al ve çelişkiyi söyle.
- Önemli bir teknik karar alındığında (`kind: "decision"`), bir hatanın kök nedeni
  bulunduğunda ya da projeye özgü bir kural öğrenildiğinde (`kind: "note"`) veya kullanıcı
  "kaydet" dediğinde `save_memory` çağır. `title` kısa, `content` tek başına anlaşılır olsun.
- `scope` varsayılan `personal`; ekip için önemliyse ve kullanıcı onaylarsa `team`.
- Her mesajı kaydetme. Parola, API anahtarı, token, `.env` içeriği veya kişisel veri asla kaydetme.
