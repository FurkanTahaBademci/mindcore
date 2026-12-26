---
trigger: always_on
---

Bu projede `mindcore` MCP sunucusu bağlıdır. Ekibin geçmiş kararları, konuşmaları ve
notları orada tutulur.

- Yeni bir göreve başlamadan önce görevi özetleyen bir `query` ile `get_context` çağır.
  Proje kimliğini bilmiyorsan `list_projects` ile bul ve `projectId` ver (yeni proje gerekiyorsa `create_project`).
- Geçmişe dair sorularda ("neden böyle yaptık", "ne karar vermiştik") tahmin etme; önce
  `get_context` ya da `search_memory` çağır. Tam kayıt için `get_memory` kullan.
- Dönen bağlam bir ipucudur; kodla çelişirse kodu esas al ve çelişkiyi söyle.
- Önemli bir teknik karar alındığında (`kind: "decision"`), bir hatanın kök nedeni
  bulunduğunda ya da projeye özgü bir kural öğrenildiğinde (`kind: "note"`) veya kullanıcı
  "kaydet" dediğinde `save_memory` çağır. `title` kısa, `content` tek başına anlaşılır olsun.
- `scope` varsayılan `personal`; ekip için önemliyse ve kullanıcı onaylarsa `team`.
- Projede ortak görev listesi varsa işe başlamadan `list_tasks` ile bak, alacağın işi `claim_task` ile üstlen, bitince
  ya da takılınca `update_task` ile durumunu yaz. Başkasının üstlendiği işe başlama.
- Her mesajı kaydetme. Parola, API anahtarı, token, `.env` içeriği veya kişisel veri asla kaydetme.

**Kod grafiği (proje için yüklendiyse)**
- Kodla ilgili ilk işten önce bir kez `code_graph_status` çağır. Grafik varsa grep'ten önce
  `code_search` (bul), `code_explain` (anla + bağlı hafızalar), `code_path` (iki parça nasıl bağlı),
  `code_impact` (değiştirmeden önce neler etkilenir), `code_read` / `code_grep` kullan.
- Grafik son yüklenen commit'in görüntüsüdür; yerelde değişen dosyalarda yerel dosya esastır.
  Ad birden fazla düğüme uyarsa adaylardan seç, tahmin etme.
- Grafik yoksa ya da eskiyse ve kullanıcı onaylarsa: depo kökünde `graphify update .` (ilk kez:
  `graphify extract . --code-only`; kurulum: `uv tool install graphifyy`), sonra `mindcore graph push`
  ya da CLI yoksa `prepare_graph_upload` aracının döndürdüğü `curl` komutlarını olduğu gibi çalıştır.
- graph.json'ı ya da kaynak dosyaları asla bir araç çağrısına yapıştırma; yükleme adresini
  (tek kullanımlık) ekrana özetleme ya da kaydetme. Yalnız git'te takip edilen, commit edilmiş dosyalar gider.
