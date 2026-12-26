---
name: mindcore-memory
description: MINDCORE ortak hafızasını kullanma kuralları. Yeni bir göreve başlarken, kullanıcı geçmiş bir kararı ya da "neden böyle yaptık" diye sorduğunda, önemli bir teknik karar alındığında veya bir hatanın kök nedeni bulunduğunda kullan. Kod grafiği için değil.
---

# MINDCORE ortak hafızası

`mindcore` MCP sunucusunda ekibin geçmiş kararları, konuşmaları ve notları tutulur.
Antigravity'de araçlar `mcp_<sunucu>_<araç>` biçiminde görünebilir (ör. `mcp_mindcore_get_context`;
eklentiyle kurulduysa sunucu adı `mindcore_mindcore`).

## Bağlamı getir

- Yeni bir göreve başlamadan önce görevi birkaç kelimeyle özetleyen bir `query` ile
  `get_context` çağır. Proje kimliğini biliyorsan `projectId` ver; bilmiyorsan
  `list_projects` ile bul.
- Geçmişe dair sorularda tahmin etme; önce `get_context` ya da `search_memory` çağır.
  Bir kaydın tamamı gerektiğinde `get_memory` kullan.
- Dönen bağlam bir ipucudur: kodla çelişiyorsa kodu esas al ve çelişkiyi kullanıcıya söyle.

## Kaydet

Şu anlarda `save_memory` çağır:

- Önemli bir teknik karar alındı → `kind: "decision"` (ne seçildi, neden, hangi seçenekler elendi).
- Bir hatanın kök nedeni bulunup çözüldü → `kind: "note"`.
- Projeye özgü bir kural, kurulum adımı veya tuzak öğrenildi → `kind: "note"`.
- Kullanıcı "bunu kaydet / hatırla" dedi.

`title` kısa ve aranabilir, `content` tek başına okunduğunda anlaşılır olsun; ilgili dosya
varsa `filePath` ver. `scope` varsayılan `personal`; ekip için önemliyse ve kullanıcı onaylarsa
`team`. Her mesajı kaydetme. Parola, API anahtarı, token, `.env` içeriği veya kişisel veri
asla kaydetme.

## Ortak görevler

- Projede ortak görev listesi varsa işe başlamadan `list_tasks` ile bak, alacağın işi `claim_task` ile üstlen, bitince
  ya da takılınca `update_task` ile durumunu yaz. Başkasının üstlendiği işe başlama.
