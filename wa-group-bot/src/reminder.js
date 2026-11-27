// Pengingat (#36): "ingetin gw jam 7 makan", "ingetin 30 menit lagi ...", "ingetin besok jam 8 ...".
// Disimpan di file JSON (tahan restart), dicek tiap menit oleh bot.
import { JsonStore } from './store.js';

// Format waktu yang didukung: "N menit lagi", "jam H" (hari ini, atau besok kalau sudah lewat),
// "besok jam H". "jam H" boleh pakai menit: "jam 7:30".
const MINUTES_RE = /(\d+)\s*(?:menit|mnt|mnit)\s+lagi/iu;
const HOUR_RE = /(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?/iu;

// WIB = UTC+7, tanpa DST. "jam H" dihitung dari jam dinding WIB, bukan zona waktu server
// (server di UTC: tanpa ini "jam 7" akan bunyi jam 14:00 WIB).
const wibDateParts = (d) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day') };
};

export function parseReminder(text, { now = new Date() } = {}) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!/^(?:tolong\s+)?(?:ingetin|ingatkan|ingetkan|remind)\b/iu.test(s)) return null;
  const body = s.replace(/^(?:tolong\s+)?(?:ingetin|ingatkan|ingetkan|remind)\s+(?:gw|gue|gua|aku|saya)?\s*/iu, '').trim();
  if (!body) return { error: 'format' };
  const nowDate = now instanceof Date ? now : new Date(now);

  const minutes = body.match(MINUTES_RE);
  if (minutes) {
    const n = Number(minutes[1]);
    if (!Number.isFinite(n) || n <= 0 || n > 60 * 24 * 7) return { error: 'format' };
    const at = new Date(nowDate.getTime() + n * 60_000);
    const message = body.replace(MINUTES_RE, '').trim().replace(/^[:\-–—]\s*/, '');
    return message ? { at, message } : { error: 'format' };
  }

  const hour = body.match(HOUR_RE);
  if (hour) {
    const h = Number(hour[1]);
    const min = Number(hour[2] ?? 0);
    if (h > 23 || min > 59) return { error: 'format' };
    const isTomorrow = /\bbesok\b/iu.test(body);
    const { year, month, day } = wibDateParts(nowDate);
    let atMs = Date.UTC(year, month - 1, day, h - 7, min); // jam H WIB = (H-7) UTC
    if (isTomorrow || atMs <= nowDate.getTime()) atMs += 24 * 3600 * 1000;
    const at = new Date(atMs);
    const message = body.replace(HOUR_RE, '').replace(/\bbesok\b/iu, '').trim().replace(/^[:\-–—]\s*/, '');
    return message ? { at, message } : { error: 'format' };
  }

  return { error: 'format' };
}

export const isDeleteReminder = (text) => typeof text === 'string'
  && /^(?:tolong\s+)?hapus\s+(?:pengingat|reminder)\b/iu.test(text.trim());

/** Daftar pengingat; tahan restart lewat JsonStore. */
export class ReminderStore {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.list = store.read() ?? [];
    if (!Array.isArray(this.list)) this.list = [];
    this.seq = this.list.reduce((max, r) => Math.max(max, r.id ?? 0), 0);
  }

  add({ chatJid, senderKey, senderName, at, message }) {
    this.seq += 1;
    const reminder = { id: this.seq, chatJid, senderKey, senderName: senderName ?? '', at: new Date(at).getTime(), message };
    this.list.push(reminder);
    this.store.save(this.list);
    return reminder;
  }

  /** Pengingat yang waktunya tiba (dan terhapus dari daftar). */
  due(now = Date.now()) {
    const t = typeof now === 'number' ? now : now.getTime();
    const ready = this.list.filter((r) => r.at <= t);
    if (ready.length) {
      this.list = this.list.filter((r) => r.at > t);
      this.store.save(this.list);
    }
    return ready;
  }

  ofChat(chatJid) {
    return this.list.filter((r) => r.chatJid === chatJid);
  }

  ofSender(chatJid, senderKey) {
    return this.list.filter((r) => r.chatJid === chatJid && r.senderKey === senderKey);
  }

  /** Hapus pengingat pengirim di chat ini (semua, atau yang pesannya mengandung `match`). Returns jumlah yang dihapus. */
  removeSender(chatJid, senderKey, match = '') {
    const needle = String(match ?? '').toLowerCase().trim();
    const before = this.list.length;
    this.list = this.list.filter((r) => !(r.chatJid === chatJid && r.senderKey === senderKey
      && (!needle || r.message.toLowerCase().includes(needle))));
    const removed = before - this.list.length;
    if (removed) this.store.save(this.list);
    return removed;
  }
}
