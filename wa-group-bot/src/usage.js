// Laporan pemakaian AI (#1 galian): tiap panggilan chat() dicatat (backend, sukses/gagal,
// token HANYA kalau API mengembalikan usage — jangan karang angka). `!kuota` menampilkan
// pemakaian hari ini. Data 7 hari terakhir, di file JSON (tahan restart).
import { JsonStore } from './store.js';

const DAY_MS = 24 * 3600 * 1000;
const dateKey = (d = new Date()) => d.toISOString().slice(0, 10);
const emptyDay = () => ({ requests: 0, ok: 0, fail: 0, tokens: 0, byBackend: {} });
const emptyBackend = () => ({ requests: 0, ok: 0, fail: 0, tokens: 0 });

export class UsageTracker {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.data = store.read() ?? {};
    if (typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
    this.prune();
  }

  prune(now = Date.now()) {
    const cutoff = dateKey(new Date(now - 7 * DAY_MS));
    let changed = false;
    for (const key of Object.keys(this.data)) {
      if (key < cutoff) { delete this.data[key]; changed = true; }
    }
    if (changed) this.store.save(this.data);
  }

  /** Catat satu panggilan AI. `tokens` hanya diisi kalau API mengembalikannya. */
  record({ backend, ok, tokens = 0 } = {}) {
    const day = this.data[dateKey()] ?? emptyDay();
    const b = day.byBackend[backend] ?? emptyBackend();
    day.requests += 1;
    b.requests += 1;
    if (ok) { day.ok += 1; b.ok += 1; } else { day.fail += 1; b.fail += 1; }
    const t = Number(tokens);
    if (Number.isFinite(t) && t > 0) { day.tokens += t; b.tokens += t; }
    day.byBackend[backend] = b;
    this.data[dateKey()] = day;
    this.store.save(this.data);
  }

  today() {
    return this.data[dateKey()] ?? emptyDay();
  }

  /** Teks `!kuota`: jumlah request + token (kalau ada datanya), per backend. */
  formatToday() {
    const d = this.today();
    const lines = ['📊 *Pemakaian AI hari ini*', ''];
    if (!d.requests) return [...lines, 'Belum ada panggilan AI hari ini 😄'].join('\n');
    lines.push(`Total: ${d.requests} request (${d.ok} berhasil, ${d.fail} gagal)`);
    if (d.tokens > 0) lines.push(`Token tercatat: ${d.tokens.toLocaleString('id-ID')}`);
    for (const [backend, b] of Object.entries(d.byBackend)) {
      const tokenPart = b.tokens > 0 ? `, ${b.tokens.toLocaleString('id-ID')} token` : '';
      lines.push(`• ${backend}: ${b.requests} request (${b.ok} ok, ${b.fail} gagal${tokenPart})`);
    }
    lines.push('', 'Kuota Groq gratis: 200.000 token/hari. Kalau token nggak muncul di atas, berarti API-nya nggak ngembaliin angka usage.');
    return lines.join('\n');
  }
}
