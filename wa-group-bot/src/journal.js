// Jurnal harian grup (#7 galian): tiap malam bot menulis satu ringkasan harian per grup
// (topik, keputusan, janji) ke file JSON. `!kemarin` = ringkasan kemarin, `!cari <kata>` =
// cari di arsip ringkasan. Arsip dibatasi 30 hari. Ringkasan hanya bisa dibaca di grup
// yang sama (kunci = chatJid), bukan lintas grup. Yang disimpan: ringkasan + indeks,
// BUKAN seluruh isi chat mentah.
import { JsonStore } from './store.js';

export const JOURNAL_KEEP_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;
const dateKey = (d = new Date()) => d.toISOString().slice(0, 10);

const wibParts = (date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(date).reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});

/** Tanggal WIB hari ini sebagai 'YYYY-MM-DD'. */
export function wibDate(now = new Date()) {
  const p = wibParts(now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Jam WIB (0-23) saat ini. */
export function wibHour(now = new Date()) {
  return Number(wibParts(now).hour);
}

/** Pengumpul pesan hari ini (memori saja, dibatasi); tiap malam diringkas jadi jurnal. */
export class JournalCollector {
  constructor({ maxMessagesPerChat = 200 } = {}) {
    this.maxMessagesPerChat = maxMessagesPerChat;
    this.buckets = new Map(); // chatJid -> { date, lines: [] }
  }

  add(chatJid, { sender, text }) {
    const clean = String(text ?? '').trim();
    if (!chatJid || !clean) return;
    const date = wibDate();
    let bucket = this.buckets.get(chatJid);
    if (!bucket || bucket.date !== date) {
      bucket = { date, lines: [] };
      this.buckets.set(chatJid, bucket);
    }
    bucket.lines.push(`${sender || 'user'}: ${[...clean].slice(0, 200).join('')}`);
    while (bucket.lines.length > this.maxMessagesPerChat) bucket.lines.shift();
  }

  /** Ambil + kosongkan bucket hari ini untuk satu chat (dipakai saat menulis jurnal malam). */
  take(chatJid) {
    const bucket = this.buckets.get(chatJid);
    if (!bucket) return null;
    this.buckets.delete(chatJid);
    return bucket;
  }

  chatJids() {
    return [...this.buckets.keys()];
  }
}

/** Arsip ringkasan harian. Data: { [chatJid]: { [date]: { summary, topics } } }. */
export class JournalStore {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.data = store.read() ?? {};
    if (typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
  }

  get(chatJid, date) {
    return this.data[chatJid]?.[date] ?? null;
  }

  /** Simpan ringkasan satu hari; arsip lebih dari 30 hari dihapus. */
  saveDay(chatJid, date, { summary, topics = [] }) {
    const chat = this.data[chatJid] ?? {};
    chat[date] = { summary, topics };
    this.data[chatJid] = chat;
    this.prune();
    this.store.save(this.data);
  }

  prune(now = Date.now()) {
    const cutoff = dateKey(new Date(now - JOURNAL_KEEP_DAYS * DAY_MS));
    for (const [chatJid, days] of Object.entries(this.data)) {
      for (const date of Object.keys(days)) {
        if (date < cutoff) delete days[date];
      }
      if (!Object.keys(days).length) delete this.data[chatJid];
    }
  }

  /** Cari kata di arsip ringkasan chat ini saja. Returns [{ date, snippet }], terbaru dulu. */
  search(chatJid, keyword) {
    const needle = String(keyword ?? '').toLowerCase().trim();
    if (!needle) return [];
    const days = this.data[chatJid] ?? {};
    return Object.entries(days)
      .filter(([, entry]) => `${entry.summary} ${(entry.topics ?? []).join(' ')}`.toLowerCase().includes(needle))
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([date, entry]) => {
        const text = entry.summary;
        const at = text.toLowerCase().indexOf(needle);
        const snippet = at < 0 ? text.slice(0, 120) : text.slice(Math.max(0, at - 40), at + 80);
        return { date, snippet: snippet.trim() };
      });
  }

  /** Ringkasan kemarin (WIB) untuk chat ini, atau null. */
  yesterday(chatJid, now = new Date()) {
    const d = new Date(now.getTime() - DAY_MS);
    return this.get(chatJid, wibDate(d));
  }
}
