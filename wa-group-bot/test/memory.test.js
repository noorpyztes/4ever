// Ingatan per user (#29): simpan + pakai + hapus fakta, tolak data sensitif + PII.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSensitive, parseForget, parseRemember, UserFacts } from '../src/memory.js';

test('memory: parseRemember — trigger simpan + bukan perintah', () => {
  assert.deepEqual(parseRemember('inget ya gw suka kopi'), { field: 'suka', value: 'kopi' });
  assert.deepEqual(parseRemember('nama gw Budi'), { field: 'nama', value: 'Budi' });
  assert.deepEqual(parseRemember('inget ya nama gw Budi'), { field: 'nama', value: 'Budi' });
  assert.deepEqual(parseRemember('gw hobi mancing'), { field: 'hobi', value: 'mancing' });
  assert.deepEqual(parseRemember('gw dari Tegal'), { field: 'kota', value: 'Tegal' });
  assert.deepEqual(parseRemember('inget ya aku suka kopi'), { field: 'suka', value: 'kopi' });
  assert.equal(parseRemember('aku suka foto Raisa'), null); // obrolan biasa, bukan perintah
  assert.equal(parseRemember('nama gw siapa'), null);
  assert.equal(parseRemember('gw dari tadi nunggu'), null);
  assert.equal(parseRemember('halo apa kabar'), null);
});

test('memory: parseForget — "lupain ..." / "lupa <hal>", bukan "gw lupa"', () => {
  assert.deepEqual(parseForget('lupain nama gw'), { target: 'nama gw' });
  assert.deepEqual(parseForget('lupa kopi'), { target: 'kopi' });
  assert.deepEqual(parseForget('lupain semua'), { target: 'semua' });
  assert.equal(parseForget('gw lupa'), null);
  assert.equal(parseForget('aku lupa passwordnya'), null);
});

test('memory: save + get + forget, per pengirim', () => {
  const facts = new UserFacts();
  assert.equal(facts.save('6281', { field: 'nama', value: 'Budi' }).ok, true);
  assert.equal(facts.save('6281', { field: 'suka', value: 'kopi' }).ok, true);
  assert.equal(facts.save('6282', { field: 'nama', value: 'Cici' }).ok, true);
  assert.deepEqual(facts.get('6281'), { nama: 'Budi', suka: 'kopi', ingat: [] });
  assert.deepEqual(facts.get('6282'), { nama: 'Cici', ingat: [] });
  assert.deepEqual(facts.get('6283'), {});
  assert.equal(facts.forget('6281', 'nama gw').ok, true);
  assert.deepEqual(facts.get('6281'), { suka: 'kopi', ingat: [] });
  assert.equal(facts.forget('6281', 'semua').ok, true);
  assert.deepEqual(facts.get('6281'), {});
});

test('memory: tolak data sensitif (keyword + angka panjang)', () => {
  const facts = new UserFacts();
  assert.equal(facts.save('6281', { field: 'ingat', value: 'password gw abc123' }).ok, false);
  assert.equal(facts.save('6281', { field: 'ingat', value: 'kode otp 123456' }).ok, false);
  assert.equal(facts.save('6281', { field: 'ingat', value: 'no rekening 1234567890' }).ok, false);
  assert.deepEqual(facts.get('6281'), {});
  assert.equal(isSensitive('sandi wifi rumah'), true);
  assert.equal(isSensitive('gw suka kopi'), false);
});

test('memory: tolak fakta yang mengandung PII (email / nomor HP)', () => {
  const facts = new UserFacts();
  assert.equal(facts.save('6281', { field: 'ingat', value: 'email gw budi@gmail.com' }).ok, false);
  assert.equal(facts.save('6281', { field: 'ingat', value: 'nomor gw 081234567890' }).ok, false);
  assert.equal(facts.save('6281', { field: 'ingat', value: 'kontak gw [NO_HP]' }).ok, false);
  assert.deepEqual(facts.get('6281'), {});
  // Fakta biasa tetap tersimpan.
  assert.equal(facts.save('6281', { field: 'suka', value: 'kopi' }).ok, true);
});
