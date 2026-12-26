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
  `list_projects` ile bul; hedef proje yoksa ve kullanıcı istiyorsa `create_project` ile oluştur).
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
- Projede ortak görev listesi varsa işe başlamadan `list_tasks` ile bak, alacağın işi `claim_task` ile üstlen, bitince
  ya da takılınca `update_task` ile durumunu yaz. Başkasının üstlendiği işe başlama.
- Her mesajı kaydetme; yalnızca sonradan işe yarayacak bilgiyi kaydet.
- **Asla** parola, API anahtarı, token, `.env` içeriği veya kişisel veri kaydetme.

**Kod grafiği (`code_*`, proje için yüklendiyse)**
- Kodla ilgili ilk işten önce bir kez `code_graph_status` çağır. Grafik varsa dosyaları grep'lemeden
  önce şunları kullan:
  - `code_search`: bir sembolü ya da "şunu yapan kod"u bul;
  - `code_explain`: tanım satırı, alt sistem, bağlantılar ve bağlı hafızalar;
  - `code_path`: iki parça nasıl bağlanıyor;
  - `code_impact`: değiştirmeden önce neler etkilenir (çağıranlar, içe aktaranlar);
  - `code_read` / `code_grep`: dosyadan satır okuma, metin/regex arama.
- Grafik son yüklenen commit'in anlık görüntüsüdür; yerelde değişen ya da commit'lenmemiş dosyalarda
  yerel dosya esastır. Ad birden fazla düğüme uyarsa araç adayları listeler: tahmin etme, seç ya da sor.
- Grafik yoksa ya da eskiyse, kullanıcı onaylarsa (kaynak kod sunucuya gider):
  1. Depo kökünde üret: `graphify-out/graph.json` varsa `graphify update .`, yoksa
     `graphify extract . --code-only` (graphify yoksa: `uv tool install graphifyy`).
  2. Yükle: `mindcore` CLI varsa `mindcore graph push`; yoksa `prepare_graph_upload` aracını çağır ve
     döndürdüğü `curl` komutlarını depo kökünde olduğu gibi çalıştır, sonra `code_graph_status` ile doğrula.
- **Asla** graph.json'ı ya da kaynak dosyaları okuyup bir araç çağrısına yapıştırma. Yükleme adresi tek
  kullanımlıktır; ekrana özetleme, hafızaya kaydetme.
- Yalnızca git'te takip edilen ve commit edilmiş dosyalar gönderilir; `.env`, anahtar dosyaları ve
  ikili dosyalar sunucuda reddedilir.
