import {
  IMAGE_SEARCH_MAX_BYTES,
  PHOTO_MAX_BYTES,
  PHOTO_MAX_SUBJECT_CHARS,
  PHOTO_USER_AGENT,
  PHOTO_WIDTH,
  PRESIDENT_PHOTO_CAPTION,
  PRESIDENT_PHOTO_URL,
} from './config.js';

const ASK_VERBS = 'kirim kirimin kirimkan kasih kasi minta liat lihat liatin tampilin tampilkan tunjukin tunjukkan cari cariin carikan';
const SOFTENERS = 'tolong coba plis please pls mau pengen pingin dong boleh bisa ada mana';
const PHOTO_REQUEST_RE = new RegExp(
  `^\\s*(?:@\\S+\\s+)*(?:(?:jira)?yut[\\s,]+)?((?:(?:${[ASK_VERBS, SOFTENERS].join(' ').split(' ').join('|')})\\s+)*)`
  + '(?:(?:aku|gue|gua|gw|saya|kita)\\s+)?(?:foto|poto|gambar|potret)(?:nya)?\\s+(.+)$',
  'isu',
);
const ASK_VERB_SET = new Set(ASK_VERBS.split(' '));
const HONORIFICS = new Set('pak bapak bu ibu si mas mbak bang kak dari'.split(' '));
const TRAILING = new Set('ga gak gk nggak ngga enggak kah min bos dong donk ya yah yuk sih deh nih tuh lah please plis pls tolong yut jirayut siapa itu sekarang gan bro sis bestie kak bang'.split(' '));
// "foto kemarin bagus banget", "gambar apa yang cocok": talk about a photo, not a request for one.
const NOT_A_SUBJECT = new Set('ini itu tadi kemarin kmrn besok yang yg gue gua gw aku saya lu lo elu kamu kita kami dia mereka di ke buat untuk utk sama dan atau bareng apa siapa mana kapan kenapa gimana berapa bagus jelek lucu keren baru lama nya aja saja juga doang profil profile pp'.split(' '));
// "foto Raisa diambil kapan?" asks about a photo. A trailing "siapa" is stripped before this check.
const QUESTION_WORDS = new Set('apa apakah siapa mana dimana kapan kenapa knp mengapa gimana gmn bagaimana berapa'.split(' '));
const PRESIDENT_NOISE = new Set('kita indonesia ri republik negara sekarang saat ini resmi prabowo subianto pak bapak yang yg terbaru terkini baru asli official hd ke 8 kedelapan'.split(' '));
// "wakil presiden", "istri prabowo", "kucing prabowo": someone else.
const NOT_THE_PRESIDENT = new Set('wakil wapres mantan eks istri anak putra adik kakak ayah keluarga kucing'.split(' '));
const PHOTO_WORDS = new Set('foto fotonya poto potonya gambar gambarnya potret potretnya'.split(' '));
const NEGATIONS = new Set('bukan jangan jgn selain kecuali'.split(' '));
const PHOTO_WORD_RE = /(?<![\p{L}\p{N}_])(?:foto|poto|gambar|potret)(?:nya)?(?![\p{L}\p{N}_])/iu;

const tokens = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * "foto presiden kita", "kirim gambar Raisa dong" -> { subject, explicit }. `explicit` is true
 * when the message asks with a verb ("kirim", "minta", ...). Returns null for anything else.
 */
export function parsePhotoRequest(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(PHOTO_REQUEST_RE);
  if (!m) return null;
  const explicit = tokens(m[1]).some((w) => ASK_VERB_SET.has(w));

  let words = m[2].replace(/\s+/g, ' ').trim().split(' ')
    .filter((w) => !/^@\d+[\p{P}\p{S}\p{M}\u200d]*$/u.test(w))
    .map((w) => w.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, ''))
    .filter(Boolean);
  while (words.length && HONORIFICS.has(words[0].toLowerCase())) words = words.slice(1);
  while (words.length && TRAILING.has(words[words.length - 1].toLowerCase())) words = words.slice(0, -1);
  if (!words.length || words.length > 5) return null;
  if (NOT_A_SUBJECT.has(words[0].toLowerCase())) return null;
  if (words.some((w) => QUESTION_WORDS.has(w.toLowerCase()))) return null;
  const subject = words.join(' ');
  if ([...subject].length > PHOTO_MAX_SUBJECT_CHARS) return null;
  return { subject, explicit };
}

const MAKE_VERBS_RE = /\b(?:bikinin|bikinkan|bikin|buatin|buatkan)\b[^.;!?]*\b(?:foto|poto|gambar|potret|video)\b/iu;

/**
 * Niat cari gambar dari kalimat biasa, tanpa "!": "cari gambar sunset", "foto kucing lucu",
 * "kucing lucu fotonya dong", "sunset ada fotonya?". Return { query } atau null.
 * Bukan permintaan generate ("yut bikinin foto ...") dan bukan pertanyaan tentang foto
 * ("foto prabowo itu diambil kapan") — keduanya ditangani jalur lain.
 */
export function parseImageSearchRequest(text) {
  if (typeof text !== 'string') return null;
  if (MAKE_VERBS_RE.test(text)) return null;
  const words = tokens(text);
  if (words.some((w) => NEGATIONS.has(w))) return null;
  if (words.some((w) => QUESTION_WORDS.has(w))) return null;
  // Bentuk biasa: (kata minta) + foto/gambar + subjek — bentuk yang sama dengan parsePhotoRequest.
  const parsed = parsePhotoRequest(text);
  if (parsed) return { query: parsed.subject };
  // Subjek di depan kata foto: "sunset ada fotonya?", "kucing lucu fotonya dong".
  // Perlu sinyal minta (kata kerja minta / "ada" / "dong" / tanda tanya) supaya obrolan
  // tentang foto ("aku suka foto Raisa") tidak ikut ketangkap.
  const photoAt = words.findIndex((w) => PHOTO_WORDS.has(w));
  if (photoAt > 0) {
    const beforeWords = words.slice(0, photoAt);
    const lastWord = words.at(-1);
    const asks = beforeWords.some((w) => ASK_VERB_SET.has(w) || w === 'ada' || w === 'punya')
      || ['dong', 'doang', 'ya', 'tolong', 'coba', 'please'].includes(lastWord)
      || /[?!]\s*$/.test(text);
    if (!asks) return null;
    let before = beforeWords
      .filter((w) => !ASK_VERB_SET.has(w) && !HONORIFICS.has(w) && !LEAD_IN.has(w) && w !== 'ada' && w !== 'punya' && w !== 'yut' && w !== 'jirayut');
    while (before.length && TRAILING.has(before[before.length - 1])) before = before.slice(0, -1);
    if (before.length && before.length <= 5 && !NOT_A_SUBJECT.has(before[0])) return { query: before.join(' ') };
  }
  return null;
}

/** Any subject naming Prabowo is the president; "presiden" alone only with filler words around it. */
export function isPresidentSubject(subject) {
  const words = tokens(String(subject ?? ''));
  if (words.some((w) => NOT_THE_PRESIDENT.has(w) || NEGATIONS.has(w))) return false;
  if (words.includes('prabowo')) return true;
  const rest = words.filter((w) => !PRESIDENT_NOISE.has(w));
  return rest.length === 1 && rest[0] === 'presiden';
}

const LEAD_IN = new Set(`${SOFTENERS} yut jirayut aku gue gua gw saya kita hai hay halo hallo helo hei hey woi oi eh guys gaes ges bang bro sis kak min gan pagi siang sore malam malem`.split(' '));
/** The message opens with an ask ("tolong kirim ..."), unlike "anak saya lihat foto prabowo tadi". */
const GREETINGS = new Set('hai hay halo hallo helo hei hey woi oi pagi siang sore malam malem'.split(' '));
const asksFirst = (words) => ASK_VERB_SET.has(words.find((w, i) => (
  !LEAD_IN.has(w) && !/^\d+$/.test(w) && !(/^semua(nya)?$/.test(w) && GREETINGS.has(words[i - 1]))
)));

/**
 * A message that mentions a photo and Prabowo in any word order ("bisa kirim fotonya pak prabowo ga?",
 * "prabowo dong fotonya") -> { subject, explicit }. Questions about a photo are left to the AI.
 */
export function parsePresidentPhotoRequest(text) {
  if (typeof text !== 'string' || !PHOTO_WORD_RE.test(text)) return null;
  const words = tokens(text);
  const at = words.indexOf('prabowo');
  if (at < 0) return null;
  // Someone else when the word is part of what the photo shows ("foto anak dari prabowo", "foto prabowo bareng keluarga"),
  // not when it comes before the photo word ("buat tugas anak saya, kirim foto prabowo").
  const photoAt = words.findIndex((w) => PHOTO_WORDS.has(w));
  if (words.slice(Math.min(photoAt, at)).some((w) => NOT_THE_PRESIDENT.has(w))) return null;
  // "istri pak prabowo fotonya dong": the word right before the name, honorifics aside.
  const before = words.slice(0, at).filter((w) => w !== 'pak' && w !== 'bapak' && w !== 'presiden');
  if (NOT_THE_PRESIDENT.has(before.at(-1))) return null;
  // "foto Gibran, bukan Prabowo", "jangan kirim foto prabowo": not a request for his portrait.
  if (words.some((w) => NEGATIONS.has(w))) return null;
  // "mana foto prabowo" asks for it; "foto prabowo itu diambil di mana" asks about it.
  if (words.some((w, i) => QUESTION_WORDS.has(w) && (w !== 'mana' || words[i - 1] === 'di'))) return null;
  return { subject: 'Prabowo Subianto', explicit: asksFirst(words) };
}

// Kata penanda varian foto presiden (bukan potret resmi): "waktu kecil", "muda", "jadul", ...
const VARIANT_WORDS = new Set('kecil muda remaja jadul dulu throwback masa waktu bayi sekolah kuliah'.split(' '));

/**
 * "foto prabowo waktu kecil" minta gambar yang berbeda dari potret resmi: kembalikan kata
 * kuncinya ("prabowo waktu kecil"), atau null untuk permintaan potret biasa ("foto prabowo",
 * "foto presiden kita", "kirim foto prabowo yang terbaru").
 */
export function presidentVariantQuery(text) {
  const parsed = parsePhotoRequest(text);
  if (parsed) {
    // 'presiden' sendiri juga kata pengisi (sama seperti PRESIDENT_NOISE), bukan varian.
    const extra = tokens(parsed.subject).filter((w) => !PRESIDENT_NOISE.has(w) && !HONORIFICS.has(w) && w !== 'presiden');
    return extra.length ? parsed.subject : null;
  }
  const words = tokens(text);
  if (!words.includes('prabowo')) return null;
  const extra = words.filter((w) => VARIANT_WORDS.has(w));
  return extra.length ? ['prabowo', ...extra].join(' ') : null;
}

/** Fixed photo for a subject, when there is one: { url, caption }. */
export function knownPhoto(subject) {
  return isPresidentSubject(subject) ? { url: PRESIDENT_PHOTO_URL, caption: PRESIDENT_PHOTO_CAPTION } : null;
}

const WIKIMEDIA_HOSTS = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org']);
const FILE_PATH_RE = /^\/wikipedia\/([a-z-]+)\/(?:thumb\/)?([0-9a-f])\/([0-9a-f]{2})\/([^/]+)(?:\/[^/]+)?$/;

function wikimediaUrl(source) {
  try {
    const url = new URL(source);
    return url.protocol === 'https:' && WIKIMEDIA_HOSTS.has(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** Wikimedia URL of the same file scaled to `width` px, or '' if it cannot be derived (SVG, other hosts). */
export function scaledWikimediaUrl(source, width = PHOTO_WIDTH) {
  const url = wikimediaUrl(source);
  const m = url?.pathname.match(FILE_PATH_RE);
  if (!m || !/\.(?:jpe?g|png|webp)$/i.test(decodeURIComponent(m[4]))) return '';
  const [, project, a, ab, file] = m;
  return `https://upload.wikimedia.org/wikipedia/${project}/thumb/${a}/${ab}/${file}/${width}px-${file}`;
}

const titleCase = (s) => s.replace(/(^|\s)(\p{L})/gu, (_, sp, ch) => sp + ch.toUpperCase());

async function summary(lang, title, { fetchImpl, timeoutMs }) {
  const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': PHOTO_USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const data = await res.json();
  return data?.type === 'standard' ? data : null;
}

async function searchPageImage(lang, subject, { fetchImpl, timeoutMs }) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: subject, gsrlimit: '3', gsrnamespace: '0',
    prop: 'pageimages|info|description', piprop: 'original|thumbnail', pithumbsize: String(PHOTO_WIDTH), inprop: 'url',
  });
  const res = await fetchImpl(`https://${lang}.wikipedia.org/w/api.php?${params}`, {
    headers: { 'User-Agent': PHOTO_USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Wikipedia search HTTP ${res.status}`);
  const pages = (await res.json())?.query?.pages;
  for (const page of (Array.isArray(pages) ? pages : []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    const imageUrls = [page.thumbnail?.source, page.original?.source].filter((u, i, all) => u && wikimediaUrl(u) && all.indexOf(u) === i);
    if (!imageUrls.length) continue;
    return { found: true, title: page.title, description: page.description ?? '', pageUrl: page.fullurl ?? '', imageUrls };
  }
  return null;
}

/**
 * Looks the subject up on Wikipedia (English, then Indonesian). Returns
 * { found: true, title, description, pageUrl, imageUrls } or { found: false, pageUrl? }.
 * Image URLs come only from the API response, never from guesses.
 */
export async function resolveWikipediaPhoto(subject, { fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  const titles = [...new Set([subject, titleCase(subject)])];
  let pageUrl = '';
  let failure = null;
  for (const lang of ['en', 'id']) {
    for (const title of titles) {
      let page;
      try {
        page = await summary(lang, title, { fetchImpl, timeoutMs });
      } catch (err) {
        failure = err;
        continue;
      }
      if (!page) continue;
      pageUrl ||= page.content_urls?.desktop?.page ?? '';
      const original = page.originalimage?.source;
      if (!original || !wikimediaUrl(original)) continue;
      const scaled = page.originalimage.width > PHOTO_WIDTH ? scaledWikimediaUrl(original) : '';
      const imageUrls = [scaled, scaled ? page.thumbnail?.source : original, page.thumbnail?.source]
        .filter((u, i, all) => u && wikimediaUrl(u) && all.indexOf(u) === i);
      return {
        found: true,
        title: page.title,
        description: page.description ?? '',
        pageUrl: page.content_urls?.desktop?.page ?? '',
        imageUrls,
      };
    }
  }
  // No article with a picture under that exact title: ask the search API (typos, nicknames, extra words).
  for (const lang of ['id', 'en']) {
    try {
      const hit = await searchPageImage(lang, subject, { fetchImpl, timeoutMs });
      if (hit) return hit;
    } catch (err) {
      failure = err;
    }
  }
  if (!pageUrl && failure) throw failure;
  return { found: false, pageUrl };
}

/** Downloads the first URL that yields an image within the size limit. */
export async function downloadPhoto(urls, { fetchImpl = globalThis.fetch, timeoutMs = 20_000, maxBytes = PHOTO_MAX_BYTES } = {}) {
  let failure = new Error('no image url');
  for (const url of urls) {
    try {
      if (!wikimediaUrl(url)) throw new Error('bukan URL Wikimedia');
      const res = await fetchImpl(url, { headers: { 'User-Agent': PHOTO_USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get('content-type') ?? '';
      if (!/^image\/(?:jpeg|png|webp)/i.test(type)) throw new Error(`tipe ${type || 'tidak dikenal'}`);
      if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('gambar terlalu besar');
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length || buffer.length > maxBytes) throw new Error('gambar kosong atau terlalu besar');
      return buffer;
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

/**
 * Seperti downloadPhoto, tapi untuk gambar hasil pencarian web (host apa pun — bukan cuma
 * Wikimedia). Tolak URL non-http(s), tipe non-gambar, dan file di atas batas (default 5MB).
 */
export async function downloadWebImage(urls, { fetchImpl = globalThis.fetch, timeoutMs = 20_000, maxBytes = IMAGE_SEARCH_MAX_BYTES } = {}) {
  let failure = new Error('no image url');
  for (const url of urls) {
    try {
      if (!/^https?:\/\//i.test(url ?? '')) throw new Error('bukan URL gambar');
      const res = await fetchImpl(url, { headers: { 'User-Agent': PHOTO_USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get('content-type') ?? '';
      if (!/^image\/(?:jpeg|png|webp|gif)/i.test(type)) throw new Error(`tipe ${type || 'tidak dikenal'}`);
      if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('gambar terlalu besar');
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length || buffer.length > maxBytes) throw new Error('gambar kosong atau terlalu besar');
      return buffer;
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

export function photoCaption({ title, description }) {
  return description ? `Nih, ${title} (${description}) 📸` : `Nih, ${title} 📸`;
}
