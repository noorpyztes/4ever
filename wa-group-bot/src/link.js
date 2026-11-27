// Ringkas link (#28): ambil isi halaman (bukan link download video/sosmed), buang tag
// HTML/iklan, lalu diringkas AI. Gagal buka -> jawab jujur, jangan karang isi.
import { LINK_EMPTY_REPLY, LINK_ERROR_REPLY } from './config.js';
import { summarizeText } from './ai.js';
import { findVideoLink } from './download.js';

const URL_RE = /(https?:\/\/[^\s<>"')\]]+|www\.[^\s<>"')\]]+)/iu;
const MAX_PAGE_CHARS = 8000;

export function extractLink(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(URL_RE);
  if (!m) return null;
  const url = m[1].startsWith('www.') ? `https://${m[1]}` : m[1];
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

/** True when the message's link is a video-download link (handled by the download feature). */
export function isDownloadLink(text) {
  return Boolean(findVideoLink(text));
}

function decodeEntities(s) {
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** HTML -> teks polos: buang script/style/nav/footer/iklan, lalu rapatkan spasi. */
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<(nav|footer|header|aside|noscript|iframe|form|button)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  const title = decodeEntities((s.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  s = s.replace(/<[^>]*>/g, ' ');
  const text = decodeEntities(s).replace(/\s+/g, ' ').trim();
  return { title, text: [...text].slice(0, MAX_PAGE_CHARS).join('') };
}

/** Fetch satu halaman dan ubah jadi teks. Returns { ok, title, text } atau { ok: false }. */
export async function fetchPageText(url, { fetchImpl = globalThis.fetch, timeoutMs = 10_000, onError = () => {} } = {}) {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'JirayutBot/1.0 (https://4ever.ai.id)', Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers?.get?.('content-type') ?? '';
    if (type && !/text\/html|application\/xhtml/i.test(type)) throw new Error(`tipe ${type}`);
    const html = await res.text();
    const { title, text } = htmlToText(html);
    if (!text) return { ok: false, empty: true };
    return { ok: true, title, text };
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}

/** Ringkas satu URL: fetch -> ringkas AI. Returns { ok, text } (text = balasan siap kirim). */
export async function summarizeLink(url, { fetchPage = fetchPageText, summarize = summarizeText, onError = () => {} } = {}) {
  const page = await fetchPage(url, { onError });
  if (!page.ok) return { ok: false, text: page.empty ? LINK_EMPTY_REPLY : LINK_ERROR_REPLY };
  const result = await summarize({ title: page.title, text: page.text });
  if (!result.ok) return { ok: false, text: LINK_ERROR_REPLY };
  const source = page.title ? `\n\nSumber: ${page.title}` : '';
  return { ok: true, text: `${result.text}${source}` };
}
