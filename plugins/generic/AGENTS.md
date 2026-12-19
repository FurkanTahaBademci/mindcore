<!--
  MINDCORE talimat parçası. Bu bölümü projenizin AGENTS.md (Codex, Cursor, Antigravity),
  GEMINI.md, .cursor/rules/*.mdc ya da kullandığınız istemcinin talimat dosyasına kopyalayın.
  MCP sunucusunun adı "mindcore" varsayılmıştır; farklı bir ad verdiyseniz araç adlarını ona göre okuyun.
-->

## MINDCORE ortak hafızası

Bu projede `mindcore` MCP sunucusu bağlıdır. Ekibin geçmiş kararları, konuşmaları ve notları
orada tutulur. Aşağıdaki kurallara uy:

**Bağlamı getir (`get_context`)**
- Yeni bir göreve başlamadan önce, görevi birkaç kelimeyle özetleyen bir `query` ile
  `get_context` çağır. Projenin kimliğini biliyorsan `projectId` ver (bilmiyorsan
  `list_projects` ile bul).
- Kullanıcı "daha önce ne karar vermiştik", "bunu neden böyle yaptık" gibi geçmişe dair
  bir şey sorduğunda tahmin etme; önce `get_context` ya da `search_memory` çağır.
- Bir kaydın tamamı gerektiğinde `get_memory` ile `id` üzerinden getir.
- Dönen bağlam bir ipucudur, kesin doğru değildir: kodla çelişiyorsa kodu esas al ve
  çelişkiyi kullanıcıya söyle.

**Kaydet (`save_memory`)**
- Şunlardan biri olduğunda `save_memory` çağır:
  - Önemli bir teknik karar alındı (`kind: "decision"`): ne seçildi, neden, hangi
    seçenekler elendi.
  - Bir hatanın kök nedeni bulundu ve çözüldü (`kind: "note"`).
  - Projeye özgü bir kural, kurulum adımı veya tuzak öğrenildi (`kind: "note"`).
  - Kullanıcı açıkça "bunu kaydet / hatırla" dedi.
- `title` kısa ve aranabilir olsun; `content` tek başına okunduğunda anlaşılır olsun
  (bağlamı, gerekçeyi ve ilgili dosya yollarını yaz). İlgili dosya varsa `filePath` ver.
- `scope` varsayılan olarak `personal` kalsın; ekip için önemliyse ve kullanıcı onaylarsa
  `team` kullan.
- Her mesajı kaydetme; yalnızca sonradan işe yarayacak bilgiyi kaydet.
- **Asla** parola, API anahtarı, token, `.env` içeriği veya kişisel veri kaydetme.
