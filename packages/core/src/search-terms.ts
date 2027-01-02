/**
 * Kelime (tam metin) araması için sorgu terimleri.
 *
 * Doğal dil sorularında ("hangi veri tabanını kullanıyoruz?") tüm kelimeleri AND ile aramak
 * neredeyse hiç sonuç vermez. Burada soru, etkisiz kelimelerden arındırılmış terimlere ayrılır;
 * veritabanı katmanı bunları OR ile birleştirir ve sıralamayı eşleşen terim sayısına bırakır.
 *
 * Türkçe ekler için basit önek eşleşmesi: uzun kelimeler kök benzeri bir öneke kesilir
 * ("kararları" → "karar*"). Gerçek kök bulma değildir; ölçüm için docs/ARCHITECTURE.md §5.1.
 */

export interface SearchTerm {
  /** Küçük harfli terim. Yalnızca harf, rakam ve dosya yolu karakterleri (. _ / -) içerir. */
  text: string;
  /** true ise `text` ile başlayan her kelime eşleşir. */
  prefix: boolean;
}

export interface SearchTermOptions {
  /** Bu uzunluk ve üstündeki saf kelimeler önek olarak aranır. */
  prefixMinLength?: number;
  /** Bu uzunluktan uzun saf kelimeler bu uzunluğa kesilir (ek atma yerine). */
  stemLength?: number;
  /** En fazla terim sayısı (çok uzun sorgular sorgu planını şişirmesin). */
  maxTerms?: number;
}

const DEFAULTS: Required<SearchTermOptions> = { prefixMinLength: 4, stemLength: 5, maxTerms: 32 };

// Küçük, elle yazılmış liste: soru kalıpları, bağlaçlar, zamirler, edatlar.
const TR = `acaba ama ancak artık aslında az bana bazı belki ben beni benim bile bir biraz biri birkaç birşey
  biz bize bizi bizim bu buna bunda bundan bunlar bunu bunun burada böyle çok çünkü da daha de defa değil
  diye en gibi hangi hangisi hangisiydi hani hem hep hepsi her hiç için ile ise işte kadar kendi kez ki kim
  kime kimi kimin mi mı mu mü mıdır midir mudur müdür mıydı miydi muydu müydü nasıl ne neden nedir neydi
  nerde nerede nereden nereye niçin niye o olan olarak oldu olduğu olsun olur ona onlar onu onun öyle sen
  siz şey şu şuna şunu tüm ve veya ya yani var yok`;
const EN = `a about after all also am an and any are as at be because been before being but by can could did
  do does doing for from had has have how i if in into is it its me my no not of on or our ours should so
  some than that the their them then there these they this those to us was we were what when where which
  while who whom why will with would you your`;

export const STOPWORDS: ReadonlySet<string> = new Set(`${TR} ${EN}`.split(/\s+/).filter(Boolean));

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}._/-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
const WORD = /^\p{L}+$/u;

/**
 * Serbest metinden arama terimleri çıkarır. Etkisiz kelimeler ve tekrarlar atılır;
 * hiçbir terim kalmazsa boş dizi döner (çağıran aramayı hiç yapmamalı).
 * Çıktı, tırnak/ters bölü/operatör karakteri içermez; tsquery'ye güvenle konabilir.
 */
export function extractSearchTerms(query: string, options: SearchTermOptions = {}): SearchTerm[] {
  const o = { ...DEFAULTS, ...options };
  const seen = new Set<string>();
  const terms: SearchTerm[] = [];
  for (const raw of query.replace(/İ/g, "i").toLowerCase().match(TOKEN) ?? []) {
    if (STOPWORDS.has(raw)) continue;
    let term: SearchTerm;
    if (WORD.test(raw) && raw.length >= o.prefixMinLength) {
      term = { text: raw.length > o.stemLength ? raw.slice(0, o.stemLength) : raw, prefix: true };
    } else {
      term = { text: raw, prefix: false };
    }
    const key = `${term.text}${term.prefix ? "*" : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= o.maxTerms) break;
  }
  return terms;
}

/**
 * Terimleri PostgreSQL `to_tsquery` sözdizimine çevirir: `'veri':* | 'karar':* | 'sql'`.
 * Terimler `extractSearchTerms`'ten gelmelidir (tırnak içermediği garanti).
 */
export function toTsQueryText(terms: readonly SearchTerm[]): string {
  return terms.map((t) => `'${t.text}'${t.prefix ? ":*" : ""}`).join(" | ");
}

// "-" bilerek kaçışlanmaz: "u" bayraklı RegExp'te karakter sınıfı dışında "\-" geçersizdir ve hata fırlatır.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Metinde kaç farklı terimin geçtiğini ve ilk eşleşmenin konumunu bulur (FTS'in uygulama
 * tarafı yaklaşığı: kelime başında eşleşme, önekli terimde devamı serbest).
 * Bağlam alaka eşiği ve uzun kayıtta alıntı konumu için kullanılır.
 */
export function matchTerms(text: string, terms: readonly SearchTerm[]): { count: number; first: number } {
  // "İ".toLowerCase() iki karakter üretir; önce dönüştürmek konumları korur.
  const lower = text.replace(/İ/g, "i").toLowerCase();
  let count = 0;
  let first = -1;
  for (const t of terms) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(t.text)}${t.prefix ? "" : "(?![\\p{L}\\p{N}])"}`, "u");
    const m = re.exec(lower);
    if (!m) continue;
    count++;
    if (first < 0 || m.index < first) first = m.index;
  }
  return { count, first };
}
