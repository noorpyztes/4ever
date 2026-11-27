import { GOOGLE_MAX_RESULTS, IMAGE_SEARCH_MAX_RESULTS, IMAGE_SEARCH_TIMEOUT_MS, SEARCH_FAILED_REPLY, SEARCH_MAX_CONTEXT_CHARS, SEARCH_MAX_QUERY_CHARS, SEARCH_USER_AGENT } from './config.js';
import { redactPii } from './pii.js';
import { extractPlace, fetchWeather, isWeatherQuestion, weatherContext, weatherReply } from './weather.js';

// Things whose answer changes daily: a failed search gets an honest fixed reply, never a guess.
const LIVE_TOPIC_RE = /\b(?:harga(?:nya)?|kurs|cuaca|skor|sekor|berita|klasemen|gempa|ihsg|prakiraan|weather|price|score|news|(?:nilai\s+tukar)|(?:hasil\s+(?:pertandingan|bola|liga|laga|pemilu|quick\s*count)))\b/iu;
// Time words alone ("lagi apa sekarang?") also search, but fall back to the plain AI answer.
const RECENCY_RE = /\b(?:sekarang|skrg|skrng|hari\s+ini|hr\s+ini|terbaru|terkini|ter-?update|semalam|tadi\s+malam|barusan|kemarin|kmrn|minggu\s+ini|bulan\s+ini|saat\s+ini|today|tonight|latest|right\s+now|current(?:ly)?|yesterday)\b/iu;

/** 'live' (prices, rates, weather, scores, news), 'recent' (only a time word) or null. */
export function searchIntent(text) {
  if (typeof text !== 'string') return null;
  if (LIVE_TOPIC_RE.test(text)) return 'live';
  if (RECENCY_RE.test(text)) return 'recent';
  return null;
}

// Kata waktu ("skrg", "hari ini", "kemarin") tidak membantu mesin pencari — hasil yang
// diminta memang yang terbaru — dan justru merusak: Google News mengembalikan artikel
// lama yang tidak lolos filter 3 hari, dan filter relevansi ikut menghitung katanya.
// Jadi query cari-web dibersihkan dari kata waktu sebelum dikirim.
const RECENCY_STRIP_RE = /\b(?:sekarang|skrg|skrng|hari\s+ini|hr\s+ini|terbaru|terkini|ter-?update|semalam|tadi\s+malam|barusan|kemarin|kmrn|minggu\s+ini|bulan\s+ini|saat\s+ini|today|tonight|latest|right\s+now|current(?:ly)?|yesterday)\b/giu;

/**
 * The user's message as a search query: no bot name, no @mentions. A short follow-up
 * ("kalau sekarang?") borrows its topic from the message it replies to.
 */
export function toSearchQuery(text, quotedText) {
  const strip = (t) => String(t ?? '')
    .replace(/@\d+/g, ' ')
    .replace(/\b(?:jira)?yut\b[,:]?/giu, ' ')
    .replace(RECENCY_STRIP_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let q = strip(text);
  if (q && quotedText && q.split(' ').length <= 3) q = `${[...strip(quotedText)].slice(0, 80).join('')} ${q}`.trim();
  return [...q].slice(0, SEARCH_MAX_QUERY_CHARS).join('');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

const clean = (s) => decodeEntities(decodeEntities(String(s ?? '').replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')).replace(/<[^>]*>/g, ' '))
  .replace(/\s+/g, ' ').trim();

/** Google News RSS -> [{ title, source, date }], newest first, only items from the last `maxAgeMs`. */
export function parseGoogleNews(xml, { now = Date.now(), maxAgeMs = 3 * 24 * 3600 * 1000, limit = 8 } = {}) {
  const items = [];
  for (const [, body] of String(xml ?? '').matchAll(/<item>(.*?)<\/item>/gs)) {
    const source = clean(body.match(/<source[^>]*>(.*?)<\/source>/s)?.[1]);
    let title = clean(body.match(/<title>(.*?)<\/title>/s)?.[1]);
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3);
    const time = Date.parse(clean(body.match(/<pubDate>(.*?)<\/pubDate>/s)?.[1]));
    if (!title || !Number.isFinite(time) || now - time > maxAgeMs) continue;
    items.push({ title, source, time });
  }
  return items.sort((a, b) => b.time - a.time).slice(0, limit)
    .map(({ title, source, time }) => ({ title, source, date: new Date(time) }));
}

/** Bing result page -> [{ title, snippet, source }] (+ `url` when `withUrls`). */
export function parseBing(html, { limit = 4, withUrls = false } = {}) {
  const results = [];
  for (const [block] of String(html ?? '').matchAll(/<li class="b_algo".*?<\/li>/gs)) {
    const title = clean(block.match(/<h2[^>]*>(.*?)<\/h2>/s)?.[1]);
    const snippet = clean(block.match(/<p[^>]*>(.*?)<\/p>/s)?.[1]);
    const cite = clean(block.match(/<cite[^>]*>(.*?)<\/cite>/s)?.[1]);
    const source = cite.replace(/^https?:\/\//, '').split(/[\s/›]/)[0].replace(/^www\./, '');
    if (!title || !snippet) continue;
    const result = { title, snippet, source };
    if (withUrls) result.url = decodeBingUrl(block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"/s)?.[1] ?? '');
    results.push(result);
    if (results.length >= limit) break;
  }
  return results;
}

/** Bing wraps real links in a /ck/a redirect: the target sits base64url-encoded in `u=`,
 *  prefixed with a 2-char marker (observed `a1`). */
export function decodeBingUrl(href) {
  const raw = String(href ?? '').replace(/&amp;/g, '&');
  if (!raw) return '';
  try {
    const u = new URL(raw, 'https://www.bing.com').searchParams.get('u');
    if (u) {
      for (const candidate of [u, u.replace(/^a\d/, '')]) {
        try {
          const decoded = Buffer.from(candidate.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
          if (/^https?:\/\//.test(decoded)) return decoded;
        } catch {}
      }
    }
  } catch {}
  return /^https?:\/\//.test(raw) ? raw : '';
}

/** DuckDuckGo redirect link -> real URL: the target sits URL-encoded in `uddg=`. */
export function decodeDuckDuckGoUrl(href) {
  const raw = String(href ?? '').replace(/&amp;/g, '&');
  if (!raw) return '';
  try {
    const target = new URL(raw, 'https://duckduckgo.com').searchParams.get('uddg');
    if (target && /^https?:\/\//.test(target)) return target;
  } catch {}
  return /^https?:\/\//.test(raw) ? raw : '';
}

/**
 * DuckDuckGo result page -> [{ title, url, snippet, source }].
 * Handles both the full HTML page (class="result__a" / class="result__snippet") and the
 * Lite page (class='result-link' / class='result-snippet', single quotes). Titles and
 * snippets come in the same order, so they are zipped by index.
 */
export function parseDuckDuckGo(html, { limit = GOOGLE_MAX_RESULTS } = {}) {
  const text = String(html ?? '');
  const titles = [];
  for (const m of text.matchAll(/<a\b[^>]*>(.*?)<\/a>/gs)) {
    const cls = m[0].match(/class=['"]([^'"]+)['"]/);
    if (!cls || (cls[1] !== 'result__a' && cls[1] !== 'result-link')) continue;
    const href = m[0].match(/href="([^"]+)"/)?.[1] ?? '';
    const title = clean(m[1]);
    const url = decodeDuckDuckGoUrl(href);
    if (title && url) titles.push({ title, url });
  }
  const snippets = [];
  for (const m of text.matchAll(/<(?:a|td)\b[^>]*>(.*?)<\/(?:a|td)>/gs)) {
    const cls = m[0].match(/class=['"]([^'"]+)['"]/);
    if (!cls || (cls[1] !== 'result__snippet' && cls[1] !== 'result-snippet')) continue;
    snippets.push(clean(m[1]));
  }
  return titles.slice(0, limit).map(({ title, url }, i) => ({
    title,
    url,
    snippet: snippets[i] ?? '',
    source: url.replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, ''),
  }));
}

/**
 * Google result page (classic /url?q= links) -> [{ title, url, snippet: '', source }].
 * Modern Google pages render results with JavaScript, so this usually finds nothing from a
 * plain fetch — it is only the last resort of the fallback chain, never the primary route.
 */
export function parseGoogle(html, { limit = GOOGLE_MAX_RESULTS } = {}) {
  const results = [];
  for (const m of String(html ?? '').matchAll(/<a[^>]*href="\/url\?q=(https?[^"&]+)[^"]*"[^>]*>(.*?)<\/a>/gs)) {
    let url = '';
    try { url = decodeURIComponent(m[1]); } catch { continue; }
    const title = clean(m[2]);
    if (!title || !/^https?:\/\//.test(url)) continue;
    results.push({ title, url, snippet: '', source: url.replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '') });
    if (results.length >= limit) break;
  }
  return results;
}

const trunc = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Hasil pencarian di-redact satu arah sebelum dipakai (sama seperti query): judul/cuplikan
// dari internet bisa saja memuat nomor HP, email, atau OTP.
const redactResult = (r) => ({
  title: redactPii(r.title ?? ''),
  url: redactPii(r.url ?? ''),
  snippet: redactPii(r.snippet ?? ''),
  source: r.source ?? '',
});

/**
 * Free, keyless web search for the !google command: DuckDuckGo Lite first, then full
 * DuckDuckGo, then Bing, then Google HTML — the first engine that returns results wins.
 * Verified live from this VM (node fetch, the transport the bot uses): DDG Lite 200 + 10
 * results, Bing needs `mkt=id-ID` (without it the page has no result markup), DDG full
 * answers 202 (bot check), Google HTML 200 but no parseable results (JS-rendered).
 * Returns { ok: true, results, engine } or { ok: false } when every route fails.
 */
export async function googleSearch(query, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  onError = () => {},
} = {}) {
  const safeQuery = redactPii(String(query ?? ''));
  const q = encodeURIComponent(safeQuery);
  const routes = [
    { name: 'DuckDuckGo Lite', url: `https://lite.duckduckgo.com/lite/?q=${q}`, parse: parseDuckDuckGo },
    { name: 'DuckDuckGo', url: `https://html.duckduckgo.com/html/?q=${q}`, parse: parseDuckDuckGo },
    { name: 'Bing', url: `https://www.bing.com/search?q=${q}&setlang=id&mkt=id-ID`, parse: (html) => parseBing(html, { limit: GOOGLE_MAX_RESULTS, withUrls: true }) },
    { name: 'Google', url: `https://www.google.com/search?q=${q}&hl=id&num=10`, parse: parseGoogle },
  ];
  for (const route of routes) {
    try {
      const html = await fetchText(route.url, { fetchImpl, timeoutMs });
      const results = route.parse(html)
        .filter((r) => r.url && isRelevant(r, safeQuery))
        .slice(0, GOOGLE_MAX_RESULTS)
        .map(redactResult);
      if (results.length) return { ok: true, results, engine: route.name };
    } catch (err) {
      onError(new Error(`${route.name}: ${err.message}`));
    }
  }
  return { ok: false };
}

/** !google reply: up to 5 results, each title + link + one snippet line. Null when no results. */
export function formatGoogleResults(results, query, { limit = GOOGLE_MAX_RESULTS } = {}) {
  const items = (results ?? []).slice(0, limit);
  if (!items.length) return null;
  const lines = [`🔍 *Hasil cari "${trunc(redactPii(String(query ?? '')).trim(), 60)}"*`, ''];
  items.forEach((r, i) => {
    const title = trunc(redactPii(r.title ?? ''), 100) || redactPii(r.url ?? '');
    const url = redactPii(r.url ?? '');
    const snippet = trunc(redactPii(r.snippet ?? ''), 120);
    lines.push(`${i + 1}. *${title}*`);
    if (url) lines.push(url);
    if (snippet) lines.push(snippet);
    lines.push('');
  });
  return lines.join('\n').trimEnd();
}

// --- Cari gambar dari web (bahasa alami, tanpa "!") ---------------------------------------
// DuckDuckGo Images: halaman utama memberi token vqd, lalu i.js mengembalikan JSON hasil.
// Bing Images (async): cadangan — format &quot;murl&quot; di-parse, tapi dari VM ini ia sering
// mengembalikan hasil query lain, jadi jangan andalkan sebagai satu-satunya sumber.

const IMAGE_URL_BAD_RE = /^(?:data:)|(?:\.svg|\.ico)(?:[?#]|$)|favicon|tracking|pixel\.gif|1x1/i;

function isImageUrl(url) {
  return /^https?:\/\//i.test(url ?? '') && !IMAGE_URL_BAD_RE.test(url);
}

function redactImageResult(r) {
  return { imageUrl: redactPii(r.imageUrl), pageUrl: redactPii(r.pageUrl), title: redactPii(r.title) };
}

/** Parse hasil JSON endpoint DuckDuckGo Images (i.js): [{ image, url, title, source }]. */
export function parseDuckDuckGoImages(data, { limit = IMAGE_SEARCH_MAX_RESULTS } = {}) {
  const results = [];
  const items = Array.isArray(data?.results) ? data.results : [];
  const seen = new Set();
  for (const item of items) {
    const imageUrl = String(item?.image ?? '');
    const pageUrl = String(item?.url ?? '');
    const title = clean(item?.title ?? '');
    if (!isImageUrl(imageUrl) || !pageUrl || seen.has(imageUrl)) continue;
    seen.add(imageUrl);
    results.push({ imageUrl, pageUrl, title });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Parse halaman async Bing Images: tiap hasil membawa "murl" (gambar), "purl" (halaman asal)
 * dan "t" (judul) — di HTML-nya ter-encode sebagai &quot;. Pasangan di-zip berdasarkan posisi
 * terdekat (purl sebelum murl, judul sesudahnya) karena urutan field-nya tidak dijamin.
 */
export function parseBingImages(html, { limit = IMAGE_SEARCH_MAX_RESULTS } = {}) {
  const text = String(html ?? '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const unesc = (s) => s.replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/\\"/g, '"');
  const at = (re) => [...text.matchAll(re)].map((m) => ({ index: m.index, value: unesc(m[1]) }));
  const murls = at(/"murl":"((?:[^"\\]|\\.)*)"/g);
  const purls = at(/"purl":"((?:[^"\\]|\\.)*)"/g);
  const titles = at(/"t":"((?:[^"\\]|\\.)*)"/g);
  const results = [];
  const seen = new Set();
  for (const m of murls) {
    const pageUrl = [...purls].reverse().find((p) => p.index < m.index)?.value ?? '';
    const title = titles.find((t) => t.index > m.index)?.value ?? '';
    if (!isImageUrl(m.value) || !pageUrl || seen.has(m.value)) continue;
    seen.add(m.value);
    results.push({ imageUrl: m.value, pageUrl, title: clean(title) });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Cari gambar di web, maks 3 hasil { imageUrl, pageUrl, title }.
 * DuckDuckGo Images dulu (vqd + i.js, halaman 1 lalu halaman 2), Bing Images cadangan.
 * Query + hasil di-redact PII; tidak ada hasil fabrikasi — { ok: false } kalau semua gagal.
 */
export async function imageSearch(query, { fetchImpl = globalThis.fetch, timeoutMs = IMAGE_SEARCH_TIMEOUT_MS, onError = () => {} } = {}) {
  const safeQuery = redactPii(String(query ?? ''));
  const q = encodeURIComponent(safeQuery);
  // DuckDuckGo Images: token vqd dari halaman utama, lalu JSON dari i.js.
  try {
    const main = await fetchText(`https://duckduckgo.com/?q=${q}&iax=images&ia=images`, { fetchImpl, timeoutMs });
    const vqd = main.match(/vqd=["']?([\d-]+)/)?.[1];
    if (vqd) {
      for (const offset of [0, 10]) {
        try {
          const res = await fetchImpl(`https://duckduckgo.com/i.js?q=${q}&l=id-id&o=json&s=${offset}&f=,,,,,&v=2.0&vqd=${vqd}`, {
            headers: { 'User-Agent': SEARCH_USER_AGENT, Accept: 'application/json', Referer: 'https://duckduckgo.com/' },
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const results = parseDuckDuckGoImages(await res.json()).map(redactImageResult);
          if (results.length) return { ok: true, results, engine: 'DuckDuckGo Images' };
        } catch (err) {
          onError(new Error(`DuckDuckGo Images s=${offset}: ${err.message}`));
        }
      }
    }
  } catch (err) {
    onError(new Error(`DuckDuckGo Images: ${err.message}`));
  }
  // Bing Images cadangan (async, mkt en-US: id-ID mengembalikan shell kosong dari sini).
  try {
    const html = await fetchText(`https://www.bing.com/images/async?q=${q}&first=0&count=35&mkt=en-US&setlang=en`, {
      fetchImpl,
      timeoutMs,
      referer: 'https://www.bing.com/images/search',
    });
    const results = parseBingImages(html).map(redactImageResult);
    if (results.length) return { ok: true, results, engine: 'Bing Images' };
  } catch (err) {
    onError(new Error(`Bing Images: ${err.message}`));
  }
  return { ok: false };
}

// Bing sometimes answers with unrelated pages; keep results sharing at least half the query words.
function isRelevant({ title, snippet }, query) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  if (!words.length) return true;
  const text = `${title} ${snippet}`.toLowerCase();
  return words.filter((w) => text.includes(w)).length * 2 >= words.length;
}

const DATE_TIME = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });

async function fetchText(url, { fetchImpl, timeoutMs, referer } = {}) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': SEARCH_USER_AGENT, 'Accept-Language': 'id-ID,id;q=0.9,en;q=0.5', ...(referer ? { Referer: referer } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Free, keyless web search: Google News (dated headlines) plus Bing (snippets), in parallel.
 * Returns { ok: true, context } with numbered lines for the AI, or { ok: false } when both are empty.
 */
export async function webSearch(query, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  now = Date.now(),
  onError = () => {},
} = {}) {
  // PII guard: query yang mengandung data sensitif di-redact sebelum dikirim ke mesin pencari.
  const safeQuery = redactPii(String(query ?? ''));
  const q = encodeURIComponent(safeQuery);
  const attempt = async (name, url, parse) => {
    try {
      return parse(await fetchText(url, { fetchImpl, timeoutMs }));
    } catch (err) {
      onError(new Error(`${name}: ${err.message}`));
      return [];
    }
  };
  const [news, web] = await Promise.all([
    attempt('Google News', `https://news.google.com/rss/search?q=${q}&hl=id&gl=ID&ceid=ID:id`, (xml) => parseGoogleNews(xml, { now })),
    attempt('Bing', `https://www.bing.com/search?q=${q}&setlang=id&mkt=id-ID`, (html) => parseBing(html).filter((r) => isRelevant(r, safeQuery))),
  ]);

  const lines = [
    ...news.map((n) => `${n.title} (${n.source || 'Google News'}, ${DATE_TIME.format(n.date)} WIB)`),
    ...web.map((w) => `${w.title}: ${w.snippet} (${w.source || 'web'}, tanggal tidak diketahui)`),
  ].map((line, i) => `${i + 1}. ${line}`);
  if (!lines.length) return { ok: false };

  let context = '';
  for (const line of lines) {
    if (context.length + line.length + 1 > SEARCH_MAX_CONTEXT_CHARS) break;
    context += (context ? '\n' : '') + line;
  }
  return { ok: true, context: context || lines[0].slice(0, SEARCH_MAX_CONTEXT_CHARS) };
}

/**
 * Answers one message: questions about current info are searched first and the results handed to
 * the AI. `quotedFromBot` says the quoted message was written by the bot. A failed search for live data returns SEARCH_FAILED_REPLY instead of a guess.
 */
export async function answerQuestion({ question, senderName, quotedText, quotedFromBot = false, history, userFacts }, { ask, search = webSearch, weather = fetchWeather, log = () => {} }) {
  // history/userFacts hanya diteruskan kalau ada isinya (supaya pemanggil lama yang tidak
  // mengirimnya tidak melihat key undefined di objek ask).
  const base = { question, senderName, quotedText };
  if (history !== undefined) base.history = history;
  if (userFacts !== undefined) base.userFacts = userFacts;
  const aboutWeather = isWeatherQuestion(question);
  if (aboutWeather) {
    const place = extractPlace(question);
    const w = await weather(place, { onError: (err) => log(`cuaca error: ${err.message}`) });
    if (w.ok) {
      log(`cuaca: "${place || '(default)'}" -> ${w.place}`);
      const answer = await ask({ ...base, searchContext: weatherContext(w) });
      return answer.ok ? answer : { ok: true, text: weatherReply(w) };
    }
    log(`cuaca: "${place || '(default)'}" -> gagal, pindah ke pencarian web`);
  }
  // A weather question whose live lookup failed is searched on the web like other live topics.
  const intent = aboutWeather ? 'live' : searchIntent(question);
  // Only the bot's own earlier answer lends its topic to a follow-up that names none ("kalau sekarang?");
  // other people's quoted messages are never sent to a search engine.
  const borrow = intent === 'recent' && quotedFromBot ? quotedText : undefined;
  const query = intent ? redactPii(toSearchQuery(question, borrow)) : ''; // PII guard: log cari-web juga pakai query yang sudah di-redact
  if (!query) return ask(base);

  const found = await search(query, { onError: (err) => log(`cari-web error: ${err.message}`) });
  if (found.ok) {
    log(`cari-web: "${query}" -> ada hasil`);
    return ask({ ...base, searchContext: found.context });
  }
  log(`cari-web: "${query}" -> gagal / tanpa hasil`);
  if (intent === 'live') return { ok: false, text: SEARCH_FAILED_REPLY };
  return ask({ ...base, searchFailed: true });
}
