// PII guard (versi ringan): regex-only, satu arah, tanpa service eksternal.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { containsPii, hasPlaceholder, luhnValid, redactPii } from '../src/pii.js';

test('pii: tiap jenis data sensitif ter-redact', () => {
  assert.equal(redactPii('hubungi gw di 081234567890 ya'), 'hubungi gw di [NO_HP] ya');
  assert.equal(redactPii('nomornya +6281234567890'), 'nomornya [NO_HP]');
  assert.equal(redactPii('email gw budi.santoso@gmail.com'), 'email gw [EMAIL]');
  assert.equal(redactPii('kode otp lu 123456'), 'kode otp lu [OTP]');
  assert.equal(redactPii('kode verifikasi 98765'), 'kode verifikasi [OTP]');
  assert.equal(redactPii('password: rahasia123'), 'password: [PASSWORD]');
  assert.equal(redactPii('password adalah rahasia123'), 'password adalah [PASSWORD]');
  assert.equal(redactPii('sandi: qwerty99'), 'sandi: [PASSWORD]');
  assert.equal(redactPii('IBAN gw DE89370400440532013000'), 'IBAN gw [IBAN]');
  assert.equal(redactPii('ktp gw 3201011234567890'), 'ktp gw [KTP]');
  assert.equal(redactPii('kartu 4111111111111111'), 'kartu [KARTU]');
  assert.equal(redactPii('nomor rekening 123456789012'), 'nomor rekening [KARTU]');
});

test('pii: teks normal TIDAK berubah (harga, hitungan, tanggal, tahun, skor)', () => {
  const normal = [
    'harga emas Rp25.000 hari ini',
    '25000*3 berapa?',
    'besok tanggal 26 November 2026',
    'tahun 2026 udah mau habis',
    'skor Persib 2-1 kemarin',
    'kuisnya 10 poin',
    'gw suka kopi',
  ];
  for (const t of normal) assert.equal(redactPii(t), t, t);
  assert.equal(containsPii('Rp25.000'), false);
  assert.equal(containsPii('25000*3'), false);
  assert.equal(containsPii('2026'), false);
});

test('pii: idempotent + containsPii + hasPlaceholder', () => {
  const once = redactPii('email budi@gmail.com dan hp 081234567890');
  assert.equal(once, 'email [EMAIL] dan hp [NO_HP]');
  assert.equal(redactPii(once), once);
  // Placeholder dihitung sebagai PII oleh containsPii (by design: artinya sudah ada data sensitif).
  assert.equal(containsPii(once), true);
  assert.equal(hasPlaceholder(once), true);
  assert.equal(hasPlaceholder('teks biasa'), false);
  assert.equal(containsPii('hubungi 081234567890'), true);
  assert.equal(containsPii('halo apa kabar'), false);
});

test('pii: Luhn — kartu valid ter-redact, angka asal tidak', () => {
  assert.equal(luhnValid('4111111111111111'), true);
  assert.equal(luhnValid('4111111111111112'), false);
  assert.equal(luhnValid('378282246310005'), true); // Amex 15 digit
});

test('pii: pencarian web dengan PII ikut ter-redact (query tidak bocor ke mesin pencari)', async () => {
  const { webSearch, answerQuestion } = await import('../src/search.js');
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, headers: { get: () => 'text/html' }, text: async () => '<html><body><p>hasil</p></body></html>' };
  };
  // webSearch langsung: URL tidak boleh berisi email/HP asli.
  await webSearch('harga emas budi@gmail.com 081234567890', { fetchImpl });
  for (const url of seen) {
    assert.doesNotMatch(url, /budi@gmail\.com|081234567890/);
    assert.match(url, /%5BEMAIL%5D|%5BNO_HP%5D/);
  }
  // answerQuestion: query yang dikirim ke search sudah di-redact.
  const queries = [];
  const r = await answerQuestion(
    { question: 'harga emas hari ini, email gw budi@gmail.com' },
    {
      ask: async () => ({ ok: true, text: 'jawaban' }),
      search: async (q) => { queries.push(q); return { ok: true, context: '1. hasil' }; },
      weather: async () => ({ ok: false }),
    },
  );
  assert.equal(r.ok, true);
  assert.equal(queries.length, 1);
  assert.doesNotMatch(queries[0], /budi@gmail\.com/);
  assert.match(queries[0], /\[EMAIL\]/);
});

test('pii: tidak ada secret yang bocor ke log (logLine me-redact balasan)', async () => {
  const { logLine } = await import('../src/logic.js');
  const line = logLine({ sender: '6281', trigger: 'pengingat', reply: 'ingetin telpon 081234567890 ya' });
  assert.doesNotMatch(line, /081234567890/);
  assert.match(line, /\[NO_HP\]/);
  const line2 = logLine({ sender: '6281', trigger: 'ingat', reply: 'Oke, gue inget: budi@gmail.com' });
  assert.doesNotMatch(line2, /budi@gmail\.com/);
  assert.match(line2, /\[EMAIL\]/);
});
