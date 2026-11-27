// Cek fakta / anti-hoax (#31): BENAR / HOAX / BELUM TERVERIFIKASI, jujur kalau tidak bisa dipastikan.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { factCheck, isFactCheckRequest, parseFactCheck } from '../src/factcheck.js';

test('factcheck: trigger + klaim dari teks / dari quote', () => {
  assert.equal(isFactCheckRequest('cek fakta bumi itu datar'), true);
  assert.equal(isFactCheckRequest('bener ga sih harga emas naik'), true);
  assert.equal(isFactCheckRequest('ini hoax ga'), true);
  assert.equal(isFactCheckRequest('halo apa kabar'), false);
  assert.deepEqual(parseFactCheck('cek fakta bumi itu datar'), { claim: 'bumi itu datar' });
  assert.deepEqual(parseFactCheck('cek ini', 'harga emas naik 10%'), { claim: 'harga emas naik 10%' });
  assert.equal(parseFactCheck('cek fakta'), null);
});

const chatWith = (verdict) => async () => ({ ok: true, text: verdict });

test('factcheck: klaim benar (ada sumber) -> ✅ BENAR', async () => {
  const r = await factCheck('Persib menang 2-1 lawan Bali United', {
    search: async () => ({ ok: true, context: '1. Persib menang 2-1 atas Bali United (detik.com)' }),
    chatImpl: chatWith('✅ BENAR\nPersib memang menang 2-1, sumber: detik.com'),
  });
  assert.equal(r.ok, true);
  assert.match(r.text, /✅ BENAR/);
});

test('factcheck: hoax jelas -> ❌ HOAX', async () => {
  const r = await factCheck('bumi itu datar', {
    search: async () => ({ ok: true, context: '1. Bumi berbentuk bulat, dibuktikan foto satelit (NASA)' }),
    chatImpl: chatWith('❌ HOAX\nBumi itu bulat, sudah dibuktikan foto satelit NASA.'),
  });
  assert.match(r.text, /❌ HOAX/);
});

test('factcheck: tidak ada hasil pencarian -> ⚠️ BELUM TERVERIFIKASI (jangan nebak)', async () => {
  const r = await factCheck('ada alien di Tegal', {
    search: async () => ({ ok: false }),
    chatImpl: chatWith('⚠️ BELUM TERVERIFIKASI\nBelum ada sumber yang bisa memastikan klaim ini.'),
  });
  assert.match(r.text, /BELUM TERVERIFIKASI/);
  // Klaim kosong -> balasan format.
  const empty = await factCheck('   ');
  assert.equal(empty.ok, false);
  // Search error tidak crash, AI gagal -> { ok: false }.
  const aiFail = await factCheck('x', {
    search: async () => ({ ok: false }),
    chatImpl: async () => ({ ok: false }),
  });
  assert.equal(aiFail.ok, false);
});
