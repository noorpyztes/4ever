// Pengingat sholat (#8, perintah Afis 25 Nov 18:13): tiap waktu sholat (Subuh, Dzuhur, Ashar,
// Maghrib, Isya — jadwal Tegal via Aladhan, modul #33) bot mengingatkan di SETIAP grup dengan
// kata-kata MEME + SARKAS + tag semua anggota grup. Nyala default di semua grup; grup bisa
// matiin per chat (toggle pola yang sama seperti briefing pagi, tapi simpanan terpisah —
// default briefing OFF, pengingat ini default ON, jadi tidak bisa berbagi satu flag).
// LARANGAN KERAS: jangan pernah pakai ancaman neraka — contoh "barang siapa melupakan sholat
// akan masuk neraka" DITOLAK Afis detik itu juga. Candanya soal kebiasaan (scroll, rebahan,
// "nanti dulu"), tetap sopan soal ibadahnya.
// Dedupe: tiap sholat 1x/hari per grup, state di file (tahan restart pm2). Grace window 15
// menit: kalau bot baru restart dan waktu sholat sudah lewat <15 menit dan belum terkirim,
// tetap kirim (catch-up — penting buat deploy mepet Isya).
import { JsonStore } from './store.js';
import { DEFAULT_PRAYER_CITY, fetchPrayerTimes } from './prayer.js';
import { wibDate } from './journal.js';

export const PRAYER_ORDER = ['Subuh', 'Dzuhur', 'Ashar', 'Maghrib', 'Isya'];
export const PRAYER_GRACE_MINUTES = 15;
export const PRAYER_GROUPS_CACHE_MS = 60 * 60 * 1000;

// 3 variasi meme + sarkas per waktu sholat. {time} diganti jam sholatnya. Dipilih
// deterministik per tanggal (semua grup dapat kalimat yang sama di hari yang sama).
export const PRAYER_REMINDER_LINES = {
  Subuh: [
    'Subuh {time} woy, bangun! Mata masih nempel di kasur tapi adzan udah manggil — gas wudhu dulu, rebahan bisa nunggu 😴🕌',
    'Woy, Subuh {time}! Yang semalem begadang scroll sampe subuh, nah ini subuhnya beneran. Bangun, sholat, baru tidur lagi 😴',
    'Subuh {time} — alarm HP kalah sama alarm langit. Bangun woy, jangan sampe matahari duluan yang bangun 🌅',
  ],
  Dzuhur: [
    'Dzuhur {time} — istirahat dulu dari kerjaan, perut boleh bunyi tapi sholat jangan kelewat 😄🕌',
    'Woy, Dzuhur {time}! Scroll TikTok bisa di-pause, sholat nggak bisa di-pause. Gas, 5 menit doang 🕌',
    'Dzuhur {time} — matahari udah di atas kepala, lu masih di depan layar? Wudhu dulu gih 🌞',
  ],
  Ashar: [
    'Ashar {time} — sore-sore gini jangan cuma rebahan + scroll doang, sempatin sholat ya 📱➡️🕌',
    'Woy, Ashar {time}! Yang dari Dzuhur tadi bilangnya "nanti dulu", ini udah Ashar. Jangan "nanti dulu" lagi 😏',
    'Ashar {time} — kopi sore boleh, sholat sore jangan lupa. Gas wudhu, abis itu lanjut santai ☕🕌',
  ],
  Maghrib: [
    'Maghrib {time} — ini waktunya paling singkat, jangan ditunda-tunda! Gas langsung, HP taro dulu 🌇🕌',
    'Woy, Maghrib {time}! Matahari udah mau pulang, lu jangan pura-pura nggak denger adzan 😌',
    'Maghrib {time} — buka HP boleh abis sholat, bukan sebelum. Gas wudhu! 🌇',
  ],
  Isya: [
    'Isya {time} cuy, HP taro dulu, yang di atas nungguin. Sholat dulu baru lanjut rebahan 😌🕌',
    'Woy, Isya {time}! Tutup hari dengan sholat, abis itu bebas mau scroll sampe pagi juga nggak ada yang marah 😌',
    'Isya {time} — seharian udah sibuk, 5 menit buat sholat masa nggak sempet? Gas, abis itu tidur nyenyak 😴🕌',
  ],
};

const wibParts = (date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(date).reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});

/** Menit sejak tengah malam WIB (0-1439). */
export function wibMinutes(now = new Date()) {
  const p = wibParts(now);
  return Number(p.hour) * 60 + Number(p.minute);
}

const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm ?? '').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

const hashStr = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};

/** Varian kata untuk satu waktu sholat di satu tanggal (deterministik). */
export function pickVariant(prayer, date) {
  const lines = PRAYER_REMINDER_LINES[prayer] ?? [];
  if (!lines.length) return '';
  return lines[hashStr(`${date}:${prayer}`) % lines.length];
}

/**
 * Satu pesan pengingat: header + kalimat meme/sarkas + baris @nomor semua partisipan.
 * Returns { text, mentions } — mentions = JID lengkap buat Baileys (biar benar-benar ngetag).
 */
export function buildPrayerReminder({ prayer, time, date = wibDate(), participants = [] }) {
  const line = pickVariant(prayer, date).replaceAll('{time}', time);
  const mentions = (participants ?? []).filter(Boolean);
  const tags = mentions.map((jid) => `@${String(jid).split('@')[0].split(':')[0]}`).join(' ');
  const text = [
    `🕌 *${prayer} — ${time} WIB*`,
    '',
    line,
    ...(tags ? ['', tags] : []),
  ].join('\n');
  return { text, mentions };
}

/**
 * Settings + log kirim. Data: { chats: { [chatJid]: { enabled } }, sent: { [chatJid]: { [date]: [prayer] } } }.
 * `chats` hanya berisi grup yang mengubah default (default: NYALA di semua grup).
 * `sent` hanya menyimpan hari ini (dedupe + grace window cuma butuh hari ini).
 */
export class PrayerReminderManager {
  constructor({ store = new JsonStore(), log = () => {}, fetchPrayer = fetchPrayerTimes, city = DEFAULT_PRAYER_CITY } = {}) {
    this.store = store;
    this.log = log;
    this.fetchPrayer = fetchPrayer;
    this.city = city;
    this.data = store.read() ?? {};
    if (typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
    this.data.chats ??= {};
    this.data.sent ??= {};
    this._timings = null; // { date, timings } — jadwal diambil sekali sehari
    this._groups = null; // { at, list } — daftar grup di-cache 1 jam
  }

  /** Nyala default di semua grup; mati hanya kalau grup itu dimatikan eksplisit. */
  isEnabled(chatJid) {
    return this.data.chats[chatJid]?.enabled !== false;
  }

  enable(chatJid) {
    this.data.chats[chatJid] = { enabled: true };
    this.store.save(this.data);
  }

  disable(chatJid) {
    this.data.chats[chatJid] = { enabled: false };
    this.store.save(this.data);
  }

  wasSent(chatJid, date, prayer) {
    return (this.data.sent[chatJid]?.[date] ?? []).includes(prayer);
  }

  markSent(chatJid, date, prayer) {
    const day = (this.data.sent[chatJid] ??= {});
    const list = (day[date] ??= []);
    if (!list.includes(prayer)) list.push(prayer);
    // Simpan hanya hari ini; tanggal lama dibuang.
    for (const d of Object.keys(day)) if (d !== date) delete day[d];
    this.store.save(this.data);
  }

  flush() {
    this.store.flush();
  }

  /** Jadwal hari ini (di-cache; gagal fetch -> null, dicoba lagi tick berikutnya). */
  async timingsFor(date) {
    if (this._timings?.date === date) return this._timings.timings;
    const result = await this.fetchPrayer(this.city);
    if (!result.ok) return null;
    this._timings = { date, timings: result.timings };
    return result.timings;
  }

  /** Waktu sholat yang sudah tiba dalam grace window terakhir (0-15 menit lalu). */
  duePrayers(now, timings) {
    const minutes = wibMinutes(now);
    return PRAYER_ORDER.filter((prayer) => {
      const elapsed = minutes - minutesOf(timings[prayer]);
      return elapsed >= 0 && elapsed < PRAYER_GRACE_MINUTES;
    });
  }

  async groups(listGroups) {
    const nowMs = Date.now();
    if (this._groups && nowMs - this._groups.at < PRAYER_GROUPS_CACHE_MS) return this._groups.list;
    const list = (await listGroups()) ?? [];
    this._groups = { at: nowMs, list };
    return list;
  }

  /**
   * Cek + kirim pengingat yang jatuh tempo. Dipanggil tiap menit dari tick terjadwal.
   * `send(chatJid, { text, mentions })` — kirim seperti send() bot (mentions ikut terkirim).
   * `listGroups()` — [{ jid, participants: [jid, ...] }] (sudah tanpa JID bot sendiri).
   * Returns jumlah pesan terkirim. Gagal kirim satu grup tidak menandai terkirim (retry menit berikut, selama masih dalam grace window).
   */
  async check(at = new Date(), { send, listGroups } = {}) {
    const date = wibDate(at);
    const timings = await this.timingsFor(date);
    if (!timings) {
      this.log('pengingat sholat gagal: jadwal tidak bisa diambil');
      return 0;
    }
    const due = this.duePrayers(at, timings);
    if (!due.length) return 0;
    if (typeof send !== 'function' || typeof listGroups !== 'function') {
      this.log('pengingat sholat: send/listGroups belum dipasang');
      return 0;
    }
    const groups = await this.groups(listGroups);
    let sent = 0;
    for (const group of groups) {
      if (!group?.jid || !this.isEnabled(group.jid)) continue;
      for (const prayer of due) {
        if (this.wasSent(group.jid, date, prayer)) continue;
        try {
          const { text, mentions } = buildPrayerReminder({
            prayer,
            time: timings[prayer],
            date,
            participants: group.participants ?? [],
          });
          await send(group.jid, { text, mentions });
          this.markSent(group.jid, date, prayer);
          sent += 1;
        } catch (err) {
          this.log(`pengingat sholat gagal ke ${group.jid}: ${err.message}`);
        }
      }
    }
    return sent;
  }
}
