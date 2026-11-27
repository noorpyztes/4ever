import {
  AI_COOLDOWN_MS,
  IMAGE_ASK_TOPIC_REPLY,
  IMAGE_TOO_LONG_REPLY,
  BOT_NUMBER,
  BRIEFING_FORMAT_REPLY,
  ARSIP_FORMAT_REPLY,
  GOOGLE_FORMAT_REPLY,
  MAX_MESSAGE_AGE_MS,
  POLL_FORMAT_REPLY,
  QUOTA_NO_DATA_REPLY,
  REMINDER_FORMAT_REPLY,
  TOKEN_BUY_URL,
  TOKEN_PRICES,
  TRIGGER_WORD,
  VIDEO_MAX_PROMPT_CHARS,
  VIDEO_ASK_TOPIC_REPLY,
  VIDEO_TOO_LONG_REPLY,
  QUOTE_NO_TEXT_REPLIES,
} from './config.js';
import { parseCalc } from './calc.js';
import { isConfirmNo, isConfirmYes } from './confirm.js';
import { MENU_BUTTONS, TOKEN_BUTTONS, extractButtonTap } from './buttons.js';
import { findVideoLink } from './download.js';
import { parseFactCheck } from './factcheck.js';
import { isFlowStart } from './flow.js';
import { searchKnowledge } from './knowledge.js';
import { extractLink, isDownloadLink } from './link.js';
import { parseForget, parseRemember } from './memory.js';
import { redactPii } from './pii.js';
import { knownPhoto, parseImageSearchRequest, parsePhotoRequest, parsePresidentPhotoRequest, presidentVariantQuery } from './photo.js';
import { parseCurrencyRequest, parsePrayerRequest } from './prayer.js';
import { isDeleteReminder, parseReminder } from './reminder.js';
import { searchIntent } from './search.js';
import { isQuizReset, isQuizScore, isQuizStart, isQuizStop } from './quiz.js';
import { isStickerRequest } from './sticker.js';
import { isVisionRequest, visionMode } from './vision.js';

const TRIGGER_RE = new RegExp(`(^|[^\\p{L}\\p{N}_])${TRIGGER_WORD}(?![\\p{L}\\p{N}_])`, 'iu');

export function containsTrigger(text) {
  return typeof text === 'string' && TRIGGER_RE.test(text);
}

const QUESTION_WORDS = [
  'apa', 'apaan', 'apakah', 'siapa', 'kapan', 'kpn', 'mana', 'dimana', 'kemana', 'darimana',
  'kenapa', 'knp', 'napa', 'mengapa', 'gimana', 'gmn', 'gmna', 'bagaimana', 'berapa', 'brp', 'ngapain',
];
// "siapa pun" (anyone) is never a question. "kapan saja" (anytime) is not one mid-sentence, but
// opening the message ("Apa saja syaratnya") or followed by "yang" ("siapa aja yang ikut") it is.
const W = '[\\p{L}\\p{N}_]';
const QUESTION_WORD_RE = new RegExp(
  `(?:^\\P{L}*|(${W}[^\\p{L}\\p{N}_]+))(?:${QUESTION_WORDS.join('|')})(?!${W})` +
    `(?!\\s+pun(?!${W}))(?!(?<=${W}[^\\p{L}\\p{N}_]+\\p{L}+)\\s+(?:saja|aja)(?!${W})(?!\\s+yang(?!${W})))`,
  'iu',
);
// Links with a scheme or www, and bare domains followed by a path or query ("a.id/x?y=1").
const URL_RE = /(?:https?:\/\/|www\.)\S+|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+[/?]\S*/giu;
const URL_TRAILING_RE = /[)\]}>"'.,!?…]+$/u;

/** A message that asks something: has a question mark (outside links) or an Indonesian question word. */
export function isQuestion(text) {
  if (typeof text !== 'string') return false;
  // Punctuation closing a link ("(https://a.id)?") belongs to the sentence, not to the link.
  const plain = text.replace(URL_RE, (url) => ` ${url.match(URL_TRAILING_RE)?.[0] ?? ''}`);
  return plain.includes('?') || QUESTION_WORD_RE.test(plain);
}

export function isGroupJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@g.us');
}

export function isPrivateJid(jid) {
  return typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));
}

export function jidUser(jid) {
  if (typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0];
}

export function isFromBot({ fromMe, senderJid, botJids = [] }) {
  if (fromMe) return true;
  const sender = jidUser(senderJid);
  if (!sender) return false;
  if (sender === BOT_NUMBER) return true;
  return botJids.some((j) => j && jidUser(j) === sender);
}

export function toMillis(messageTimestamp) {
  if (messageTimestamp == null) return null;
  const n = typeof messageTimestamp === 'object' && typeof messageTimestamp.toNumber === 'function'
    ? messageTimestamp.toNumber()
    : Number(messageTimestamp);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n * 1000;
}

export function isStale(messageTimestamp, now = Date.now(), maxAgeMs = MAX_MESSAGE_AGE_MS) {
  const ms = toMillis(messageTimestamp);
  if (ms == null) return false;
  return now - ms > maxAgeMs;
}

export function extractText(content) {
  if (!content) return '';
  // Tap tombol quick-reply kembali sebagai ID tombolnya ("!token"), jadi di-routing decide()
  // seperti perintah yang diketik.
  const tap = extractButtonTap(content);
  if (tap) return tap.trim();
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ''
  ).trim();
}

// Any message type can carry a quote: text, media captions, and stickers/audio that have no text.
function quoteContext(content) {
  if (!content || typeof content !== 'object') return null;
  for (const part of Object.values(content)) {
    const info = part && typeof part === 'object' ? part.contextInfo : null;
    if (info?.quotedMessage) return info;
  }
  return null;
}

export function extractQuotedText(content) {
  const quoted = quoteContext(content)?.quotedMessage;
  return quoted ? extractText(quoted) : '';
}

/** JIDs @mentioned in the message (contextInfo.mentionedJid of any message type). */
export function extractMentionedJids(content) {
  if (!content || typeof content !== 'object') return [];
  for (const part of Object.values(content)) {
    const jids = part && typeof part === 'object' ? part.contextInfo?.mentionedJid : null;
    if (Array.isArray(jids) && jids.length) return jids.filter((j) => typeof j === 'string');
  }
  return [];
}

/** JID of the author of the message this one replies to (swipe-reply), or ''. */
export function extractQuotedSender(content) {
  const participant = quoteContext(content)?.participant;
  return typeof participant === 'string' ? participant : '';
}

/** Disappearing-message timer (seconds) carried by an incoming message, or 0 when the chat has none. */
export function extractEphemeralExpiration(content) {
  if (!content || typeof content !== 'object') return 0;
  for (const part of Object.values(content)) {
    const expiration = Number(part && typeof part === 'object' ? part.contextInfo?.expiration : 0);
    if (Number.isFinite(expiration) && expiration > 0) return expiration;
  }
  return 0;
}

/** sendMessage options for a reply to `msg`: quoted, and disappearing when the incoming message was. */
export function sendOptions(msg, content) {
  const ephemeralExpiration = extractEphemeralExpiration(content);
  return ephemeralExpiration ? { quoted: msg, ephemeralExpiration } : { quoted: msg };
}

export function parseCommand(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^!([a-z]+)\b/i);
  return m ? m[1].toLowerCase() : null;
}

export const COMMANDS = {
  menu: 'Daftar semua command',
  help: 'Sama kayak !menu',
  token: 'Daftar harga Token Muse AI',
  promo: 'Channel promo Shopee + website',
  musik: 'Link musik gratis',
  kuota: 'Pemakaian AI bot hari ini',
  poll: 'Bikin polling: !poll tanya | opsi1 | opsi2',
  kemarin: 'Ringkasan obrolan kemarin',
  google: 'Cari di Google: !google <kata>',
  cari: 'Cari di Google (alias !google)',
  arsip: 'Cari di arsip ringkasan: !arsip <kata>',
  briefing: 'Briefing pagi (jadwal sholat): !briefing on/off/jam',
};

function menuText() {
  const lines = Object.entries(COMMANDS).map(([name, desc]) => `• !${name} — ${desc}`);
  return [
    '🤖 *Menu Jirayut*',
    '',
    ...lines,
    '',
    'Perintah "/" (canned): /harga /promo /musik /jam /tanggal /sapa',
    'Di grup, semua chat dibalas AI — nggak perlu sebut kata *jirayut* lagi.',
    '🎬 Minta video 10 detik: *yut bikinin video <topik>* (contoh: yut bikinin video kucing main bola)',
    '🖼️ Minta gambar buatan AI: *yut bikinin foto <topik>* (contoh: yut bikinin foto pantai waktu senja)',
    '📸 Minta foto tokoh: *kirim foto <nama>* (contoh: kirim foto presiden kita)',
    '🖼️ Cari gambar di web: *foto kucing lucu* / *cari gambar sunset* / *kucing lucu fotonya dong* — gue cariin + kirim gambarnya',
    '👀 Lihat foto: kirim foto + tanya (contoh: ini apa? / baca ini) — gue liat langsung fotonya',
    '⭐ Rate foto: kirim foto + *rate dong* — gue kasih nilai + komen',
    '😂 Stiker nggak gue balesin — kirim chat teks aja 😅',
    '🎙️ Kirim voice note — gue dengerin terus jawab (kalau bisa, jawabnya pake suara juga)',
    '🧠 Inget fakta: *inget ya gw suka kopi* — gue inget terus; *lupain ...* buat hapus (minta konfirmasi dulu)',
    '📝 Ringkas obrolan: *ringkasin* / *rangkum* / *tadi ngomongin apa*',
    '🔗 Ringkas link: kirim link artikel — gue ringkasin isinya',
    '🔍 Cari di Google: *!google <kata>* (alias: *!cari*) — hasil web langsung, bukan dari AI',
    '🕵️ Cek fakta: *cek fakta <klaim>* — gue cek bener/hoax apa nggak',
    '🕌 Jadwal sholat: *jadwal sholat* / *maghrib jam berapa* (default Tegal)',
    '💵 Kurs: *kurs* / *100 dollar berapa rupiah*',
    '🏷️ Bikin stiker: kirim gambar + *jadiin stiker*',
    '🎲 Kuis: *kuis* buat mulai, *skor* buat papan skor, *stop kuis* buat berhenti',
    '⏰ Pengingat: *ingetin gw 30 menit lagi makan* / *ingetin gw jam 7 makan*',
    '👋 Kenalan: *kenalan yuk* — gue tanya nama, kota, hobi lu satu-satu',
    '🪪 Tanya "siapa lu" — gue kenalin diri + kirim foto gue',
  ].join('\n');
}

const TOKEN_PRICE_TEXT = [
  '💎 *Harga Token Muse AI*',
  '',
  ...TOKEN_PRICES.map((p) => `• ${p.amount}  — Rp${p.price.toLocaleString('id-ID')}`),
  '',
  `Beli di sini: ${TOKEN_BUY_URL}`,
].join('\n');

const STATIC_REPLIES = {
  token: TOKEN_PRICE_TEXT,
  promo: [
    '🛍️ *Promo Shopee*',
    '',
    'Join channel promo: https://whatsapp.com/channel/0029VbE8Q4cIt5roX8IeBu0g',
    'Website: https://4ever.ai.id',
  ].join('\n'),
  musik: '🎵 Musik gratis di https://4ever.ai.id/musik.html',
};

const NOT_WORD_BEFORE = '(?<![\\p{L}\\p{N}_])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}_])';
const VIDEO_TRIGGER_RE = new RegExp(`${NOT_WORD_BEFORE}(?:jira)?yut${NOT_WORD_AFTER}`, 'iu');
const VIDEO_PHRASE_ALL_RE = new RegExp(
  `${NOT_WORD_BEFORE}(?:bikinin|bikinkan|bikin|buatin|buatkan|buat)\\s+(?:(?:aku|gue|gua|gw|saya|kita|kami)\\s+)?(video|foto|poto|gambar)(?:nya)?${NOT_WORD_AFTER}`,
  'giu',
);
// "gimana cara bikin video ...?" is a question for the AI, not a request. Question words veto
// anywhere in the same clause; "tutorial"/"tips" only when attached to the phrase via connector
// words, so "untuk tutorial besok, bikin video ..." stays a request.
const HOW_TO_QUESTION = new Set('cara caranya gimana gmn gimna bagaimana bgmn'.split(' '));
const HOW_TO_NOUN = new Set('tutorial tips'.split(' '));
const HOW_TO_CONNECTORS = new Set('sih ya nih dong biar supaya agar untuk utk kalau kalo klo mau bisa aku gue gua gw saya kita kami yang yg'.split(' '));
// Word right before the phrase that makes it not an instruction ("jangan bikin video", "udah bikin video",
// "siapa yang bikin video", and "buat" meaning "for": "prompt apa yang dipakai buat foto tadi?").
const NOT_REQUEST_BEFORE = new Set('jangan jgn usah gausah gusah udah udh sudah pernah lagi sedang suka yang yg siapa kenapa knp apa dipakai dipake kepake pakai pake'.split(' '));
const SENTENCE_END_RE = /[.;:!?…\n]/u;
const CLAUSE_BREAK_RE = /[,.;:!?…\n]/u;
const DECLINE = new Set('jangan jgn usah gausah gusah'.split(' '));
const CARRIES_ACROSS_LINES = new Set([...HOW_TO_QUESTION, ...DECLINE]);
const FILLER = new Set('dong donk ya yah yak yuk sih deh nih tuh lah please plis pls tolong ok oke gan bro sis bestie kak bang'.split(' '));
const LEADING_ONLY = new Set('tentang soal mengenai ttg yang yg'.split(' '));
const TRIGGERS = new Set(['yut', 'jirayut']);
const MAX_RAW_TOPIC_CHARS = VIDEO_MAX_PROMPT_CHARS * 2;

const bareWord = (w) => w.toLowerCase().replace(/^\p{P}+|\p{P}+$/gu, '');
const isPunct = (w) => /^\p{P}+$/u.test(w);
// Sentence punctuation only, so "C#" or "C++" keep their symbols.
const EDGE_PUNCT_RE = /^[.,;:!?…~"'“”‘’()[\]-]+|[.,;:!?…~"'“”‘’()[\]-]+$/gu;

// '' when the phrase after `before` is an instruction, otherwise why not: 'declined' ("jangan bikin foto") or 'other'.
function notARequestReason(before) {
  // Words, line breaks and punctuation runs as separate tokens: "eh…jangan ," -> ['eh', '…', 'jangan', ','].
  // WhatsApp formatting markers (*bold*, _italic_, ~strike~, `mono`) and "(asides)" are dropped.
  const isWord = (t) => /^[\p{L}\p{N}]/u.test(t);
  const raw = (before.match(/[\p{L}\p{N}]+|\n|[()]|[^\s\p{L}\p{N}()]+/gu) ?? []).map((t) => t.toLowerCase());
  const tokens = [];
  let depth = 0;
  let prev = '';
  for (const t of raw) {
    const blankLine = t === '\n' && prev === '\n';
    prev = t;
    if (t === '(') { depth += 1; continue; }
    if (t === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0 || /^[*_~`]+$/.test(t)) continue;
    // A line break ends the clause after a finished line ("udah 👍") or a blank line ("udah\n\nbikin video");
    // "gimana caranya\nbikin video" continues it, and a bare "jangan"/"gimana caranya" carries across blank lines.
    const last = tokens[tokens.length - 1];
    if (t === '\n' && (!tokens.length || (isWord(last) && (!blankLine || CARRIES_ACROSS_LINES.has(last))))) continue;
    tokens.push(t);
  }

  let k = tokens.length - 1;
  while (k >= 0 && !isWord(tokens[k]) && !SENTENCE_END_RE.test(tokens[k])) k -= 1;
  if (k >= 0 && isWord(tokens[k]) && NOT_REQUEST_BEFORE.has(tokens[k])) {
    const isRepeat = tokens[k] === 'lagi' && tokens[k - 1] === 'sekali';
    if (!isRepeat) return DECLINE.has(tokens[k]) ? 'declined' : 'other';
  }

  let attached = true;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const t = tokens[i];
    if (!isWord(t)) {
      if (SENTENCE_END_RE.test(t) || t.includes(',')) return '';
      continue;
    }
    if (HOW_TO_QUESTION.has(t)) return 'other';
    if (HOW_TO_NOUN.has(t) && attached) return 'other';
    if (!HOW_TO_CONNECTORS.has(t)) attached = false;
  }
  return '';
}

function cleanTopic(words, { leadingTriggers, trailingTriggers }) {
  const drop = (w, leading) => {
    const b = bareWord(w);
    if (TRIGGERS.has(b)) return leading ? leadingTriggers : trailingTriggers;
    return isPunct(w) || FILLER.has(b) || (leading && LEADING_ONLY.has(b));
  };
  let i = 0;
  let j = words.length;
  while (i < j && drop(words[i], true)) i += 1;
  while (j > i && drop(words[j - 1], false)) j -= 1;
  return { topic: words.slice(i, j).join(' ').replace(EDGE_PUNCT_RE, ''), subjectMarked: words.slice(0, i).some((w) => LEADING_ONLY.has(bareWord(w))) };
}

/**
 * Natural-language video or photo request: the message mentions yut/jirayut AND a phrase like
 * "bikinin video" / "bikinin foto". Returns null if it is not a request, otherwise
 * { kind: 'video' | 'image', topic } or { kind, error: 'empty' | 'too-long' }.
 * "yut bikinin video kucing main bola" -> { kind: 'video', topic: 'kucing main bola' }.
 */
export function parseMediaRequest(text) {
  if (typeof text !== 'string' || !VIDEO_TRIGGER_RE.test(text)) return null;
  // A declined phrase does not end the search: "yut jangan bikin foto, bikinin video kucing" asks for the video.
  // The next phrase only counts in a new clause ("jangan bikin foto atau bikin video" declines both),
  // and never when the message is a how-to question ("gimana cara bilang 'jangan bikin foto, bikin video'").
  let m = null;
  let before = '';
  let declinedEnd = -1;
  for (const candidate of text.matchAll(VIDEO_PHRASE_ALL_RE)) {
    if (declinedEnd >= 0 && !CLAUSE_BREAK_RE.test(text.slice(declinedEnd, candidate.index))) return null;
    before = text.slice(0, candidate.index);
    const reason = notARequestReason(before);
    if (!reason) { m = candidate; break; }
    if (reason !== 'declined') return null;
    // Only the sentence holding the declined phrase: "yut gimana kabar? jangan bikin foto, bikinin video" still asks.
    const words = before.split(/[.!?…\n]/u).pop().toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.some((w) => HOW_TO_QUESTION.has(w))) return null;
    declinedEnd = candidate.index + candidate[0].length;
  }
  if (!m) return null;
  const kind = m[1].toLowerCase() === 'video' ? 'video' : 'image';

  const raw = text.slice(m.index + m[0].length).replace(/\s+/g, ' ').trim();
  if ([...raw].length > MAX_RAW_TOPIC_CHARS) return { kind, error: 'too-long' };
  const words = raw ? raw.split(' ') : [];
  // A trailing "... ya yut" just addresses the bot. If the bot was already addressed before the
  // phrase, a mention inside the topic is the subject ("yut, bikin video Jirayut melawan naga"),
  // and so is a lone mention after "tentang/soal" ("yut, bikin video tentang Jirayut").
  const addressed = VIDEO_TRIGGER_RE.test(before);
  let { topic, subjectMarked } = cleanTopic(words, { leadingTriggers: !addressed, trailingTriggers: true });
  if (!topic && addressed && subjectMarked) ({ topic } = cleanTopic(words, { leadingTriggers: false, trailingTriggers: false }));

  if (!topic) return { kind, error: 'empty' };
  if ([...topic].length > VIDEO_MAX_PROMPT_CHARS) return { kind, error: 'too-long' };
  return { kind, topic };
}

function parseKind(text, wanted) {
  const r = parseMediaRequest(text);
  if (!r || r.kind !== wanted) return null;
  const { kind, ...rest } = r;
  return rest;
}

export const parseVideoRequest = (text) => parseKind(text, 'video');
export const parseImageRequest = (text) => parseKind(text, 'image');

export function commandReply(command) {
  if (command === 'menu' || command === 'help') return menuText();
  return STATIC_REPLIES[command] ?? null;
}

/** Tombol quick-reply untuk balasan command (null = teks biasa, tanpa tombol). */
export function commandButtons(command) {
  if (command === 'menu' || command === 'help') return MENU_BUTTONS;
  if (command === 'token') return TOKEN_BUTTONS;
  return null;
}

// Identitas bot: "siapa lu" / "lu siapa" / "siapa jirayut" / "who are you" (bukan "siapa presiden").
const IDENTITY_RE = /\b(?:siapa\s+(?:lu|elu|kamu|jirayut)|lu\s+siapa|elu\s+siapa|kamu\s+siapa|nama\s+lu\s+siapa|who\s+are\s+you)\b/iu;
export function isIdentityRequest(text) {
  return typeof text === 'string' && IDENTITY_RE.test(text);
}

// Ringkas obrolan (#30).
const SUMMARIZE_RE = /\b(?:ringkasin|rangkumin|rangkum|ringkas\s+obrolan|catch\s+up|tadi\s+ngomongin\s+apa)\b/iu;
export function isSummarizeRequest(text) {
  return typeof text === 'string' && SUMMARIZE_RE.test(text);
}

// Perintah "/" (canned, fitur 5): /harga /promo /musik /jam /tanggal /sapa.
export function parseSlashCommand(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^\/([a-z]+)\b/i);
  return m ? m[1].toLowerCase() : null;
}

const WIB_DATE = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' });
const WIB_TIME = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });

/** Balasan canned dengan placeholder {nama} (nama WA pengirim) dan {tanggal}/{jam} (WIB). */
export function slashReply(command, { senderName = '', now = new Date() } = {}) {
  const fill = (s) => s
    .replaceAll('{nama}', senderName?.trim() || 'bestie')
    .replaceAll('{tanggal}', WIB_DATE.format(now))
    .replaceAll('{jam}', WIB_TIME.format(now));
  switch (command) {
    case 'harga': return TOKEN_PRICE_TEXT;
    case 'promo': return STATIC_REPLIES.promo;
    case 'musik': return STATIC_REPLIES.musik;
    case 'jam': return fill('Sekarang jam {jam} WIB ⏰');
    case 'tanggal': return fill('Hari ini {tanggal} 📅');
    case 'sapa': return fill('Hai {nama}! 👋 Ada yang bisa gue bantu?');
    default: return null;
  }
}

// Polling WA asli (#5 galian): !poll pertanyaan | opsi1 | opsi2 (2-12 opsi).
export function parsePoll(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^!poll\s+([\s\S]+)$/i);
  if (!m) return null;
  const parts = m[1].split('|').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return { error: 'few' };
  const [question, ...options] = parts;
  if (options.length > 12) return { error: 'many' };
  if ([...question].length > 200 || options.some((o) => [...o].length > 100)) return { error: 'long' };
  return { question, options };
}

// Briefing pagi (#2 galian): !briefing on | off | jam <0-23> | (kosong = status).
export function parseBriefingCommand(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^!briefing(?:\s+(.+))?$/i);
  if (!m) return null;
  const arg = (m[1] ?? '').trim().toLowerCase();
  if (!arg || arg === 'status') return { mode: 'status' };
  if (arg === 'on' || arg === 'nyala' || arg === 'aktif') return { mode: 'on' };
  if (arg === 'off' || arg === 'mati' || arg === 'matiin' || arg === 'nonaktif') return { mode: 'off' };
  const hour = arg.match(/^jam\s+(\d{1,2})$/);
  if (hour) {
    const h = Number(hour[1]);
    if (h >= 0 && h <= 23) return { mode: 'hour', hour: h };
  }
  return { error: 'format' };
}

/**
 * Decide what to do with an incoming message, without touching WhatsApp.
 * Returns { action: 'ignore' | 'command' | 'ai' | 'video' | 'image' | 'photo' | 'image-search' | 'download' | 'vision' | 'voice' | 'static' | 'identity' | 'remember' | 'forget-confirm' | 'summarize' | 'link' | 'factcheck' | 'prayer' | 'currency' | 'sticker' | 'quiz-start' | 'quiz-answer' | 'quiz-score' | 'quiz-stop' | 'quiz-reset-confirm' | 'reminder' | 'reminder-delete-confirm' | 'slash' | 'knowledge' | 'flow-start' | 'flow' | 'confirm-yes' | 'confirm-no' | 'poll' | 'journal-yesterday' | 'journal-search' | 'google-search' | 'briefing', reason?, link?, command?, reply?, prompt?, subject?, url?, caption?, question?, query?, keyword?, mode?, variant?, ... }.
 */
export function decide({
  chatJid, text, fromMe, senderJid, botJids, quotedSenderJid, mentionedJids, messageTimestamp, hasImage = false, hasSticker = false, hasAudio = false, quizActive = false, flowActive = false, confirmPending = null, usage = null, quotedText = '', senderName = '', now = Date.now(), random = Math.random,
}) {
  if (isFromBot({ fromMe, senderJid, botJids })) return { action: 'ignore', reason: 'self' };
  if (isStale(messageTimestamp, now)) return { action: 'ignore', reason: 'stale' };

  // Only groups and 1:1 chats; status@broadcast, broadcast lists and channels are never answered.
  const inGroup = isGroupJid(chatJid);
  const inPrivate = isPrivateJid(chatJid);
  if (!inGroup && !inPrivate) return { action: 'ignore', reason: 'other-chat' };

  // Matched against the linked account only, not BOT_NUMBER, which may be someone else's number.
  const quotedUser = jidUser(quotedSenderJid);
  const repliesToBot = Boolean(quotedUser) && (botJids ?? []).some((j) => j && jidUser(j) === quotedUser);
  // An @mention of the linked account addresses the bot, like the trigger word does.
  const botUsers = new Set((botJids ?? []).filter(Boolean).map(jidUser));
  const mentionsBot = (mentionedJids ?? []).some((j) => botUsers.has(jidUser(j)));

  // Balas semua (Afis 26 Nov 2026): di grup, tiap pesan teks dianggap ditujukan ke bot —
  // kata "jirayut", tanda tanya, @mention, dan balasan ke pesan bot bukan lagi syarat.
  // Di DM memang sudah begitu dari dulu. Pesan yang ditujukan ke bot inilah yang boleh
  // masuk ke daun-daun fitur (foto, cari gambar, stiker, vision, voice note) di bawah.
  const addressed = inPrivate || inGroup || containsTrigger(text) || isQuestion(text) || repliesToBot || mentionsBot || searchIntent(text) === 'live';

  // Stiker tidak dibalas (Afis 26 Nov 2026): "balas semua" berlaku untuk chat teks, bukan stiker.
  if (hasSticker && !text) return { action: 'ignore', reason: 'sticker' };

  // A bare photo addressed to the bot (any DM, or a reply/mention in a group) is described.
  if (hasImage && !text) {
    if (inPrivate || repliesToBot || mentionsBot) return { action: 'vision', question: '', mode: 'ask' };
    return { action: 'ignore', reason: 'no-text' };
  }

  // A voice note is transcribed first, then answered like a text message. Balas semua:
  // voice note di grup juga ditranskrip + dijawab, sama seperti di DM.
  if (hasAudio) {
    if (addressed) return { action: 'voice' };
    return { action: 'ignore', reason: 'no-trigger' };
  }

  // A sticker or bare media sent as a reply to the bot gets a canned answer, without calling the AI.
  // Stiker tetap tidak dibalas meskipun me-reply pesan bot (lihat cabang stiker di atas).
  if (!text) {
    if (hasSticker) return { action: 'ignore', reason: 'sticker' };
    if (!repliesToBot) return { action: 'ignore', reason: 'no-text' };
    const i = Math.min(QUOTE_NO_TEXT_REPLIES.length - 1, Math.floor(random() * QUOTE_NO_TEXT_REPLIES.length));
    return { action: 'static', reply: QUOTE_NO_TEXT_REPLIES[i] };
  }

  // Konfirmasi yang menunggu jawaban ("yakin mau hapus X?"): "ya" mengeksekusi permintaan
  // spesifik itu, "batal" membatalkannya. Selain itu pending tetap menunggu (basi 5 menit).
  if (confirmPending) {
    if (isConfirmYes(text)) return { action: 'confirm-yes', pending: confirmPending };
    if (isConfirmNo(text)) return { action: 'confirm-no', pending: confirmPending };
  }

  const command = parseCommand(text);
  if (command) {
    if (command === 'kuota') {
      return { action: 'command', command, reply: usage?.formatToday?.() ?? QUOTA_NO_DATA_REPLY };
    }
    if (command === 'poll') {
      const poll = parsePoll(text);
      if (poll?.question) return { action: 'poll', question: poll.question, options: poll.options };
      return { action: 'command', command, reply: POLL_FORMAT_REPLY };
    }
    if (command === 'kemarin') return { action: 'journal-yesterday' };
    // Cari di Google (#25): !google utama, !cari alias. !cari dulunya cari arsip ringkasan —
    // arsip pindah ke !arsip supaya fungsinya tetap ada.
    if (command === 'google' || command === 'cari') {
      const query = text.trim().replace(/^!(?:google|cari)\s*/i, '').trim();
      if (query) return { action: 'google-search', query };
      return { action: 'command', command, reply: GOOGLE_FORMAT_REPLY };
    }
    if (command === 'arsip') {
      const keyword = text.trim().replace(/^!arsip\s*/i, '').trim();
      if (keyword) return { action: 'journal-search', keyword };
      return { action: 'command', command, reply: ARSIP_FORMAT_REPLY };
    }
    if (command === 'briefing') {
      const parsed = parseBriefingCommand(text);
      if (parsed?.mode) return { action: 'briefing', ...parsed };
      return { action: 'command', command, reply: BRIEFING_FORMAT_REPLY };
    }
    const reply = commandReply(command);
    if (reply) return { action: 'command', command, reply };
  }

  // Kuis grup (#35): mulai/stop/skor/reset dan jawaban soal — trigger eksplisit, jadi jalan
  // di grup tanpa perlu kata "jirayut".
  if (isQuizStop(text)) return { action: 'quiz-stop' };
  if (isQuizReset(text)) return { action: 'quiz-reset-confirm' };
  if (isQuizScore(text)) return { action: 'quiz-score' };
  if (isQuizStart(text)) return { action: 'quiz-start' };

  // Flow kenalan (fitur 5): mulai dengan "kenalan yuk", lanjutkan dengan jawaban polos.
  if (isFlowStart(text)) return { action: 'flow-start' };
  if (flowActive) return { action: 'flow' };

  // A video link is downloaded only when it is addressed to the bot: any DM, or a mention / reply in a group.
  const link = findVideoLink(text);
  if (link && (inPrivate || repliesToBot || mentionsBot)) return { action: 'download', link };

  const media = parseMediaRequest(text);
  if (media) {
    const isVideo = media.kind === 'video';
    const command = isVideo ? 'video' : 'image';
    if (media.error === 'empty') return { action: 'command', command, reply: isVideo ? VIDEO_ASK_TOPIC_REPLY : IMAGE_ASK_TOPIC_REPLY };
    if (media.error === 'too-long') return { action: 'command', command, reply: isVideo ? VIDEO_TOO_LONG_REPLY : IMAGE_TOO_LONG_REPLY };
    return { action: command, prompt: media.topic };
  }

  // "foto presiden kita": an existing photo is looked up and sent, not generated. A bare "foto <x>"
  // in a group needs the same signals as an AI answer, or an asking verb ("kirim foto <x>") —
  // the photo parsers also match mere mentions ("tadi foto prabowo viral banget"), so the
  // trigger/question/reply/mention gate stays: a statement about a photo is chatter for the
  // AI, not a request to send one.
  const presPhoto = parsePresidentPhotoRequest(text);
  const photo = presPhoto ?? parsePhotoRequest(text);
  if (photo && (inPrivate || photo.explicit || containsTrigger(text) || isQuestion(text) || repliesToBot || mentionsBot)) {
    // Varian spesifik ("foto prabowo waktu kecil") bukan potret resmi: kirim hasil cari gambar.
    if (presPhoto) {
      const variant = presidentVariantQuery(text);
      if (variant) return { action: 'photo', subject: variant, variant: true };
    }
    return { action: 'photo', subject: photo.subject, ...knownPhoto(photo.subject) };
  }

  // Cari gambar dari web (bahasa alami, tanpa "!"): "kucing lucu fotonya dong", "sunset ada fotonya?".
  // Pola "foto X" biasa sudah ditangani cabang foto di atas (resolver lama dulu, lalu cari web).
  if (!hasImage) {
    const imageSearch = parseImageSearchRequest(text);
    if (imageSearch && addressed) {
      return { action: 'image-search', query: imageSearch.query };
    }
  }

  // Bikin stiker dari gambar (#34): gambar + "jadiin stiker".
  if (hasImage && isStickerRequest(text) && addressed) {
    return { action: 'sticker' };
  }

  // A photo WITH a caption: the bot looks at it (vision) instead of answering from text alone.
  // Same addressing as an AI answer, plus explicit look-at-this-photo wording ("rate dong", "ini apa").
  if (hasImage && (addressed || isVisionRequest(text))) {
    return { action: 'vision', question: text, mode: visionMode(text) };
  }

  // Jawaban kuis yang sedang jalan (sesudah cek media, supaya link/foto di tengah kuis tetap jalan).
  if (quizActive) return { action: 'quiz-answer' };

  // Identitas bot: "siapa lu" — trigger eksplisit, jalan di grup tanpa kata "jirayut".
  if (isIdentityRequest(text)) return { action: 'identity' };

  // Trigger eksplisit lain yang jalan di grup tanpa perlu kata "jirayut".
  if (isSummarizeRequest(text)) return { action: 'summarize' };
  const fact = parseFactCheck(text, quotedText);
  if (fact) return { action: 'factcheck', claim: fact.claim };
  const prayer = parsePrayerRequest(text);
  if (prayer) return { action: 'prayer', city: prayer.city };
  const reminder = parseReminder(text, { now: new Date(now) });
  if (reminder) {
    if (reminder.error) return { action: 'command', command: 'reminder', reply: REMINDER_FORMAT_REPLY };
    return { action: 'reminder', at: reminder.at.getTime(), message: reminder.message };
  }
  if (isDeleteReminder(text)) {
    const match = text.trim().replace(/^(?:tolong\s+)?hapus\s+(?:pengingat|reminder)\s*/iu, '').trim();
    return { action: 'reminder-delete-confirm', match };
  }

  // Balas semua (Afis 26 Nov 2026): di grup maupun DM, tiap pesan teks dijawab — tanpa
  // perlu kata "jirayut", pertanyaan, @mention, balasan ke pesan bot, atau topik info terkini.
  // Daun-daun di bawah (ingat/lupa, ringkas link, kurs, slash, RAG, hitung, AI) jalan untuk
  // semua chat teks; yang tetap diabaikan hanya pesan bot sendiri, pesan basi, stiker,
  // dan media tanpa teks (cabang-cabang di atas).
  if (!addressed) return { action: 'ignore', reason: 'no-trigger' };

  // Ingatan per user (#29): simpan fakta, atau hapus (hapus minta konfirmasi dulu, #3 galian).
  const remember = parseRemember(text);
  if (remember) return { action: 'remember', ...remember };
  const forget = parseForget(text);
  if (forget) return { action: 'forget-confirm', target: forget.target };

  // Ringkas link (#28): satu URL http(s), bukan link download video.
  const pageUrl = extractLink(text);
  if (pageUrl && !isDownloadLink(text)) return { action: 'link', url: pageUrl };

  // Kurs (#33).
  const currency = parseCurrencyRequest(text);
  if (currency) return { action: 'currency', ...currency };

  // Perintah "/" (canned, fitur 5).
  const slash = parseSlashCommand(text);
  if (slash) {
    const reply = slashReply(slash, { senderName });
    if (reply) return { action: 'slash', command: slash, reply };
  }

  // RAG lokal (#6 galian): pertanyaan soal harga token / info bot dijawab dari data, bukan model.
  const known = searchKnowledge(text);
  if (known) return { action: 'knowledge', reply: known.answer };

  // Arithmetic is computed by code: the AI model gets sums wrong.
  const calc = parseCalc(text);
  if (calc) return { action: 'calc', expression: calc.expression, reply: calc.reply };
  return { action: 'ai' };
}

export class RateLimiter {
  constructor(windowMs = AI_COOLDOWN_MS) {
    this.windowMs = windowMs;
    this.last = new Map();
  }

  tryAcquire(key, now = Date.now()) {
    const prev = this.last.get(key);
    if (prev != null && now - prev < this.windowMs) return false;
    this.last.set(key, now);
    if (this.last.size > 5000) this.prune(now);
    return true;
  }

  remainingMs(key, now = Date.now()) {
    const prev = this.last.get(key);
    return prev == null ? 0 : Math.max(0, this.windowMs - (now - prev));
  }

  release(key) {
    this.last.delete(key);
  }

  prune(now = Date.now()) {
    for (const [k, t] of this.last) if (now - t >= this.windowMs) this.last.delete(k);
  }
}

export function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Message content for a text reply. A sender without a WhatsApp name is tagged by number
 * ("@628..." + mentions), so the reply still says who it is for. `forceTag` (balasan gabungan
 * dari agregasi burst) selalu men-tag nomor pengirim, meskipun ada nama WA-nya.
 */
export function replyContent(text, { senderName, senderJid, forceTag = false } = {}) {
  const user = jidUser(senderJid);
  if ((!String(senderName ?? '').trim() || forceTag) && user) return { text: `@${user} ${text}`, mentions: [senderJid] };
  return { text };
}

export function logLine({ sender, trigger, reply, now = new Date() }) {
  // PII guard: log tidak pernah mencetak rahasia asli — balasan yang mengandung data
  // sensitif (mis. teks pengingat/flow yang mengulang ucapan user) dicatat versi redact-nya.
  const snippet = truncate(redactPii(String(reply ?? '').replace(/\s+/g, ' ')), 80);
  return `[${now.toISOString()}] sender=${sender} trigger=${trigger} reply="${snippet}"`;
}
