// Ingatan per user (#29): fakta per pengirim (nama, kesukaan, hal yang diminta diingat),
// disimpan di file JSON lewat JsonStore (tahan restart). Data sensitif tidak pernah disimpan.
import { MEMORY_FORGET_ALL_REPLY, MEMORY_FORGET_NONE_REPLY, MEMORY_SENSITIVE_REPLY } from './config.js';
import { containsPii, hasPlaceholder } from './pii.js';
import { JsonStore } from './store.js';

// Password, OTP/kode, nomor rekening, alamat lengkap, KTP/NIK: tolak simpan.
// Termasuk juga angka panjang (>= 10 digit berurutan) yang mirip nomor rekening/HP sensitif.
const SENSITIVE_RE = /\b(password|sandi|pin|otp|kode\s*(otp|verifikasi|rahasia)|rekening|no\s*rekening|alamat\s+(lengkap|rumah)|ktp|nik|no\s*ktp|nomor\s*(rekening|kartu|ktp))\b/iu;
const LONG_DIGITS_RE = /\d[\d\s-]{9,}\d/u;

export function isSensitive(text) {
  const s = String(text ?? '');
  return SENSITIVE_RE.test(s) || LONG_DIGITS_RE.test(s.replace(/rp\s?/i, ''));
}

// "inget ya ..." / "nama gw ..." / "gw suka ..." / "hobi gw ..." / "gw dari ..."
// -> { field, value } (field: nama|suka|kota|hobi|ingat) atau null kalau bukan perintah ingat.
export function parseRemember(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  let m = s.match(/^(?:tolong\s+)?inget\s+(?:ya|dong|nih|bang|bro)?\s*(.+)$/iu);
  if (m) {
    const rest = m[1].trim();
    // "inget ya nama gw Budi" -> simpan sebagai nama, bukan catatan mentah.
    const inner = parseRememberStructured(rest, true);
    return inner ?? { field: 'ingat', value: rest };
  }
  return parseRememberStructured(s, false);
}

const TIME_WORDS = new Set('tadi kemarin kmrn besok sekarang skrg dulu sini sana luar'.split(' '));
const QUESTION_WORDS = new Set('siapa apa mana kapan kenapa gimana bagaimana berapa'.split(' '));
const FILLER_ONLY = new Set('banget sih dong ya banget sih banget dong'.split(' '));

function parseRememberStructured(s, allowAku) {
  // Perintah simpan polos ("gw suka ...", "nama gw ...") hanya untuk kata ganti gaul gw/gue/gua:
  // "aku suka foto Raisa" itu obrolan biasa, bukan perintah ingat. Lewat "inget ya ..." semua
  // kata ganti boleh ("inget ya aku suka kopi").
  const who = allowAku ? '(?:gw|gue|gua|aku|saya)' : '(?:gw|gue|gua)';
  let m = s.match(new RegExp(`^(?:nama|nma)\\s+${who}\\s+(.+)$`, 'iu'));
  if (m) {
    const v = cleanValue(m[1]);
    if (QUESTION_WORDS.has(v.toLowerCase().split(' ')[0])) return null;
    return { field: 'nama', value: v };
  }
  m = s.match(new RegExp(`^${who}\\s+suka\\s+(.+)$`, 'iu'));
  if (m) {
    const v = cleanValue(m[1]);
    if (v.toLowerCase().split(' ').every((w) => FILLER_ONLY.has(w))) return null;
    return { field: 'suka', value: v };
  }
  m = s.match(new RegExp(`^${who}\\s+hobi(?:nya)?\\s+(.+)$`, 'iu'));
  if (m) return { field: 'hobi', value: cleanValue(m[1]) };
  m = s.match(new RegExp(`^${who}\\s+(?:dari|tinggal\\s+di|asal(?:nya)?\\s+dari)\\s+(.+)$`, 'iu'));
  if (m) {
    const v = cleanValue(m[1]);
    if (TIME_WORDS.has(v.toLowerCase().split(' ')[0])) return null;
    return { field: 'kota', value: v };
  }
  m = s.match(new RegExp(`^${who}\\s+(?:namanya|nama)\\s+(.+)$`, 'iu'));
  if (m) {
    const v = cleanValue(m[1]);
    if (QUESTION_WORDS.has(v.toLowerCase().split(' ')[0])) return null;
    return { field: 'nama', value: v };
  }
  return null;
}

const cleanValue = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');

// "lupain ..." / "lupa <hal>" / "lupain semua" -> { target } atau null.
// "gw lupa" (aku lupa) bukan perintah hapus: objeknya tidak boleh diawali kata ganti orang.
export function parseForget(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  const m = s.match(/^(?:tolong\s+)?lupa(?:in)?\s+(.+)$/iu); // "lupa <hal>" dan "lupain <hal>"
  if (!m) return null;
  const target = cleanValue(m[1]);
  if (!target || /^(gw|gue|gua|aku|saya|lu|lo|kamu)\b/iu.test(target)) return null;
  return { target };
}

const FACT_LABELS = { nama: 'nama', suka: 'kesukaan', kota: 'kota', hobi: 'hobi' };

/** Fakta per pengirim. Data: { [userKey]: { nama, suka, kota, hobi, ingat: [catatan] } }. */
export class UserFacts {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.data = store.read() ?? {};
    if (typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
  }

  get(userKey) {
    const facts = this.data[userKey];
    return facts ? { ...facts, ingat: [...(facts.ingat ?? [])] } : {};
  }

  /** Simpan satu fakta. Returns { ok, reply } — reply sudah dalam gaya gaul. */
  save(userKey, { field, value }) {
    const v = cleanValue(value);
    if (!v) return { ok: false, reply: 'Yang mau diinget apaan? 😅 Contoh: *inget ya gw suka kopi*' };
    // PII guard: jangan simpan fakta yang mengandung data sensitif / hasil redact.
    if (isSensitive(`${field} ${v}`) || containsPii(v) || hasPlaceholder(v)) return { ok: false, reply: MEMORY_SENSITIVE_REPLY };
    const facts = this.data[userKey] ?? { ingat: [] };
    if (field === 'ingat') {
      facts.ingat = [...(facts.ingat ?? []), v].slice(-20);
    } else {
      facts[field] = v;
    }
    this.data[userKey] = facts;
    this.store.save(this.data);
    const label = FACT_LABELS[field];
    return {
      ok: true,
      reply: label ? `Oke, gue inget ${label} lu: ${v} 👍` : `Oke, gue inget ya: ${v} 👍`,
    };
  }

  /** Hapus satu fakta ("lupain nama gw") atau semuanya ("lupain semua"). Returns { ok, reply }. */
  forget(userKey, target) {
    const t = String(target ?? '').toLowerCase().trim();
    const facts = this.data[userKey];
    if (!facts || (!facts.ingat?.length && !facts.nama && !facts.suka && !facts.kota && !facts.hobi)) {
      return { ok: false, reply: MEMORY_FORGET_NONE_REPLY };
    }
    if (/^(semua|semua(nya)?|all)$/iu.test(t)) {
      delete this.data[userKey];
      this.store.save(this.data);
      return { ok: true, reply: MEMORY_FORGET_ALL_REPLY };
    }
    const field = Object.keys(FACT_LABELS).find((k) => t.includes(FACT_LABELS[k]) || t.includes(k));
    if (field && facts[field]) {
      delete facts[field];
      this.store.save(this.data);
      return { ok: true, reply: `Oke, ${FACT_LABELS[field]} lu udah gue lupain 👋` };
    }
    const before = facts.ingat?.length ?? 0;
    facts.ingat = (facts.ingat ?? []).filter((note) => !note.toLowerCase().includes(t));
    if (facts.ingat.length < before) {
      this.store.save(this.data);
      return { ok: true, reply: `Oke, udah gue lupain: ${target} 👋` };
    }
    return { ok: false, reply: MEMORY_FORGET_NONE_REPLY };
  }
}
