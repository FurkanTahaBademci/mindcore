# Yerel sunucu

MINDCORE'u buluttaki sunucu yerine kendi bilgisayarınızda çalıştırabilir, istediğiniz an buluta dönebilirsiniz.
Gereken tek şey Node.js 22+ ve bu deponun kopyasıdır; Docker ve `.env` gerekmez.

```bash
npm install       # ilk sefer
npm run local     # http://localhost:8787
```

İlk açılışta tarayıcıda şifre belirleme sayfası açılır (hesap: `yerel@mindcore.local`, değiştirmek için
`npm run local -- --email ben@ornek.com`). Sonraki açılışlarda aynı hesapla giriş yapılır. Kapatmak için `Ctrl+C`.

| Seçenek | Anlamı |
|---|---|
| `--port 9000` | Başka port |
| `--dir <klasör>` | Veri klasörü (varsayılan `~/.mindcore/local`; ya da `MINDCORE_LOCAL_DIR`) |
| `--reset-password` | Yerel hesap için şifre sıfırlama bağlantısı |
| `--no-open` | Tarayıcıyı açma |

## Yerel ve bulut arasında geçiş

**CLI:** Oturumlar sunucu başına saklanır, geçerken çıkış yapmak gerekmez.

```bash
mindcore use local     # http://localhost:8787
mindcore login         # bu sunucuda ilk sefer
mindcore use cloud     # buluta dön
mindcore use           # seçili sunucuyu göster
```

Başka port kullanıyorsanız adresi yazın: `mindcore use http://localhost:9000`. `MINDCORE_URL` tanımlıysa seçimin önüne geçer.

**Yapay zekâ araçları:** Yerel panelde **Araç bağla** sayfasını açın; oradaki düğme ve komutlar yerel adresi içerir.
Aynı adla (`mindcore`) eklendiği için önceki adresin yerini alır. Dönmek için bulut panelindeki aynı sayfayı kullanın.
Claude Code'da önce `claude mcp remove --scope user mindcore` çalıştırın; eklentiyi kullanıyorsanız bunun yerine
`MINDCORE_URL=http://localhost:8787` ortam değişkenini tanımlayıp Claude Code'u yeniden başlatın.
Claude'un web sürümü bilgisayarınızdaki adrese ulaşamaz; yerel sunucu yalnızca bu bilgisayardaki araçlarla çalışır.

## Bilinmesi gerekenler

- Yerel ve bulut hafızaları **ayrıdır**; kayıtlar aralarında taşınmaz ve eşitlenmez.
- Sunucu yalnızca `127.0.0.1` dinler, ağdaki başka cihazlardan erişilemez. Gömülü veritabanı şifresizdir ve sunucu
  açıkken rastgele bir yerel porttadır; paylaşılan bir bilgisayarda aynı makinedeki diğer kullanıcılar erişebilir.
- Anlamsal arama modeli (~120 MB) ilk açılışta indirilir, sonra metinler dışarı gönderilmeden bilgisayarda işlenir.
  Kapatmak için `EMBEDDING_PROVIDER=none`.
- Yedek: sunucuyu kapatıp veri klasörünü kopyalayın. Aynı klasörü iki sunucu aynı anda açamaz.
- Çok kişili kullanım için uygun değildir (gömülü veritabanı tek bağlantı kullanır); ekip için README'deki PostgreSQL kurulumunu kullanın.
