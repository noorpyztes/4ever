// Konfirmasi sebelum aksi yang mengubah data (#3 galian): hapus fakta user, hapus
// pengingat, reset skor kuis. Konfirmasi mengunci ke permintaan spesifik itu (satu pending
// per pengirim per chat, kedaluwarsa 5 menit); jawaban "ya" yang basi atau duplikat tidak
// mengeksekusi apa-apa.
export const CONFIRM_TTL_MS = 5 * 60 * 1000;

const YES_RE = /^\s*(?:ya|iya|y|yup|gas|oke|ok|setuju|yakin|lakukan|hapus\s+aja|iya\s+hapus)\s*[.!?]?\s*$/iu;
const NO_RE = /^\s*(?:batal|cancel|nggak|gak|ga|tidak|tida|jangan|nggak\s+usah|gak\s+usah|nggak\s+jadi)\s*[.!?]?\s*$/iu;

export const isConfirmYes = (text) => YES_RE.test(String(text ?? ''));
export const isConfirmNo = (text) => NO_RE.test(String(text ?? ''));

/** Pending confirmations: key `${chatJid}::${senderKey}` -> { action, label, data, createdAt }. */
export class ConfirmManager {
  constructor({ ttlMs = CONFIRM_TTL_MS, now = Date.now, log = () => {} } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.log = log;
    this.pending = new Map();
  }

  key(chatJid, senderKey) {
    return `${chatJid}::${senderKey}`;
  }

  /** Minta konfirmasi; kembalikan teks pertanyaan yang dikirim ke user. */
  request(chatJid, senderKey, { action, label, data = {} }) {
    const pending = { action, label, data, createdAt: this.now() };
    this.pending.set(this.key(chatJid, senderKey), pending);
    return `Yakin mau hapus ${label}? 😅 Balas *ya* buat lanjut, atau *batal* buat nggak jadi.`;
  }

  /** Pending yang masih berlaku untuk pengirim ini (null kalau tidak ada / sudah basi). */
  get(chatJid, senderKey) {
    const p = this.pending.get(this.key(chatJid, senderKey));
    if (!p) return null;
    if (this.now() - p.createdAt > this.ttlMs) {
      this.pending.delete(this.key(chatJid, senderKey));
      return null;
    }
    return p;
  }

  /** Jawaban "ya": kembalikan pending dan hapus (sekali pakai). */
  take(chatJid, senderKey) {
    const p = this.get(chatJid, senderKey);
    if (p) this.pending.delete(this.key(chatJid, senderKey));
    return p;
  }

  /** Jawaban "batal": hapus pending, kembalikan label-nya. */
  cancel(chatJid, senderKey) {
    const p = this.get(chatJid, senderKey);
    if (p) this.pending.delete(this.key(chatJid, senderKey));
    return p;
  }
}
