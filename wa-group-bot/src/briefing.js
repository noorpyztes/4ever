// Briefing pagi (#2 galian, modifikasi Afis): JADWAL SHOLAT SAJA (Tegal, modul #33),
// TANPA cuaca/kurs/BNB. Kirim tiap pagi (default 07:00 WIB) ke chat yang mengaktifkannya.
// Bisa dimatikan per chat; jangan kirim dua kali sehari; jam bisa diubah.
// Kata-katanya TAJEM + kayak meme: lucu soal bangunnya, tetap sopan soal ibadahnya.
import { JsonStore } from './store.js';
import { DEFAULT_PRAYER_CITY, fetchPrayerTimes, prayerJokes } from './prayer.js';
import { wibDate, wibHour } from './journal.js';

export const BRIEFING_DEFAULT_HOUR = 7;

/** Settings + log kirim. Data: { chats: { [chatJid]: { enabled, hour } }, sent: { [chatJid]: 'YYYY-MM-DD' } }. */
export class BriefingManager {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.data = store.read() ?? {};
    if (typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
    this.data.chats ??= {};
    this.data.sent ??= {};
  }

  isEnabled(chatJid) {
    return this.data.chats[chatJid]?.enabled === true;
  }

  hour(chatJid) {
    const h = this.data.chats[chatJid]?.hour;
    return Number.isInteger(h) && h >= 0 && h <= 23 ? h : BRIEFING_DEFAULT_HOUR;
  }

  enable(chatJid, hour = null) {
    const current = this.data.chats[chatJid] ?? {};
    this.data.chats[chatJid] = { enabled: true, hour: hour ?? current.hour ?? BRIEFING_DEFAULT_HOUR };
    this.store.save(this.data);
    return this.data.chats[chatJid];
  }

  disable(chatJid) {
    const current = this.data.chats[chatJid] ?? {};
    this.data.chats[chatJid] = { ...current, enabled: false };
    this.store.save(this.data);
  }

  setHour(chatJid, hour) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
    const current = this.data.chats[chatJid] ?? { enabled: true };
    this.data.chats[chatJid] = { ...current, hour };
    this.store.save(this.data);
    return this.data.chats[chatJid];
  }

  /** Chat yang harus dikirimi briefing sekarang (jam cocok + belum terkirim hari ini). */
  dueChats(now = new Date()) {
    const today = wibDate(now);
    const hour = wibHour(now);
    return Object.entries(this.data.chats)
      .filter(([chatJid, s]) => s.enabled && (s.hour ?? BRIEFING_DEFAULT_HOUR) === hour && this.data.sent[chatJid] !== today)
      .map(([chatJid]) => chatJid);
  }

  markSent(chatJid, now = new Date()) {
    this.data.sent[chatJid] = wibDate(now);
    this.store.save(this.data);
  }
}

/** Satu pesan briefing: jadwal sholat Tegal dengan candaan per waktu. */
export function buildBriefing({ city = DEFAULT_PRAYER_CITY, date = '', timings }) {
  const jokes = prayerJokes(timings);
  const order = ['Subuh', 'Dzuhur', 'Ashar', 'Maghrib', 'Isya'];
  const lines = [
    `🌅 *Selamat pagi! Jadwal Sholat ${city}*${date ? ` — ${date}` : ''}`,
    '',
    ...order.map((name) => jokes[name]),
    '',
    'Jangan sampai kelewat ya, sholat dulu baru gas lagi 😄🕌',
  ];
  return lines.join('\n');
}

/** Ambil jadwal sholat lalu bangun teks briefing. Returns { ok, text }. */
export async function makeBriefing({ fetchPrayer = fetchPrayerTimes, city = DEFAULT_PRAYER_CITY } = {}) {
  const result = await fetchPrayer(city);
  if (!result.ok) return { ok: false };
  return { ok: true, text: buildBriefing({ city, date: result.date, timings: result.timings }) };
}
