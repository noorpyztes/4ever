// PII guard (versi ringan, regex murni — tanpa dependency, tanpa service eksternal, tanpa vault).
// redactPii(text) mengganti data sensitif dengan placeholder SATU ARAH (tidak bisa dikembalikan).
// Teks biasa harus lolos utuh: harga (Rp25.000), hitungan (25000*3), tanggal, tahun, skor.
export const PII_PLACEHOLDERS = ['[NO_HP]', '[EMAIL]', '[OTP]', '[PASSWORD]', '[KARTU]', '[IBAN]', '[KTP]'];
const PLACEHOLDER_RE = /\[(NO_HP|EMAIL|OTP|PASSWORD|KARTU|IBAN|KTP)\]/;

export function hasPlaceholder(text) {
  return PLACEHOLDER_RE.test(String(text ?? ''));
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IBAN_RE = /\b[A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g;
// HP Indonesia: 08xx / 628xx / +62 8xx (9-13 digit total, boleh pakai spasi/dash).
const PHONE_ID_RE = /(?<![\dA-Za-z])(?:\+62[\s-]?|62[\s-]?|0)8(?:[\s-]?\d){7,11}\b/g;
// HP internasional lain: + diikuti 10-15 digit (boleh pakai spasi/dash).
const PHONE_INTL_RE = /(?<![\dA-Za-z])\+(?:\d[\s-]?){9,14}\d\b/g;
// OTP/kode: 4-8 digit di dekat kata otp/verifikasi/pin/kode (bukan "kode pos").
const OTP_RE = /\b(?:otp|verifikasi|pin|kode\s+(?!pos\b)(?:otp|verifikasi|rahasia)?)\b[^0-9\n]{0,20}(\d{4,8})(?!\d)/giu;
// Password: kata password/sandi/pass + (":", "=", "adalah", "nya", atau nilai mirip password).
const PASSWORD_RE = /\b(password|sandi|pass|pwd)(\s*[:=]\s*|\s+adalah\s+|\s+nya\s+|\s+)(\S+)/giu;
// Nomor rekening / KTP yang disebut eksplisit ("rekening 123...", "ktp 123...").
const REKENING_RE = /\b(?:rekening|norek|no\s*rekening)\b[^0-9\n]{0,20}(\d{8,19})(?!\d)/giu;
const KTP_WORD_RE = /\b(?:ktp|nik|no\s*ktp)\b[^0-9\n]{0,20}(\d{16})(?!\d)/giu;
// Rangkaian digit panjang (13-19 digit, boleh pakai spasi/dash): kartu (Luhn valid) atau KTP (16 digit).
const LONG_DIGITS_RE = /(?<!\d)\d(?:[\s-]?\d){12,18}(?!\d)/g;

/** Cek Luhn (nomor kartu 13-19 digit). */
export function luhnValid(digits) {
  const d = String(digits ?? '').replace(/\D/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i -= 1) {
    let n = Number(d[i]);
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/**
 * Redact data sensitif dari teks. Idempotent: placeholder hasil redact tidak cocok
 * dengan pola apa pun, jadi memanggil dua kali hasilnya sama.
 */
export function redactPii(text) {
  let s = String(text ?? '');
  if (!s) return s;
  // IBAN dulu: digit-didalamnya bisa disangka nomor kartu kalau dibiarkan.
  s = s.replace(IBAN_RE, '[IBAN]');
  s = s.replace(EMAIL_RE, '[EMAIL]');
  s = s.replace(PHONE_ID_RE, '[NO_HP]');
  s = s.replace(PHONE_INTL_RE, '[NO_HP]');
  s = s.replace(OTP_RE, (m, digits) => m.slice(0, m.length - digits.length) + '[OTP]');
  s = s.replace(REKENING_RE, (m, digits) => m.slice(0, m.length - digits.length) + '[KARTU]');
  s = s.replace(KTP_WORD_RE, (m, digits) => m.slice(0, m.length - digits.length) + '[KTP]');
  s = s.replace(PASSWORD_RE, (m, word, sep, value) => {
    const explicit = /[:=]|adalah|nya/.test(sep);
    const looksLikePassword = value.length >= 6 && /[\d\W_]/.test(value);
    return explicit || looksLikePassword ? `${word}${sep}[PASSWORD]` : m;
  });
  s = s.replace(LONG_DIGITS_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (luhnValid(digits)) return '[KARTU]';
    if (digits.length === 16) return '[KTP]';
    return m;
  });
  return s;
}

/** True kalau teks mengandung data sensitif (atau sudah berisi placeholder redact). */
export function containsPii(text) {
  const s = String(text ?? '');
  return hasPlaceholder(s) || redactPii(s) !== s;
}
