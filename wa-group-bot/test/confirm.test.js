// Konfirmasi sebelum aksi hapus/ubah (#3 galian): kunci ke permintaan spesifik, sekali pakai, basi 5 menit.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfirmManager, isConfirmNo, isConfirmYes } from '../src/confirm.js';

test('confirm: "ya" / "batal" dikenali, kalimat biasa bukan konfirmasi', () => {
  assert.equal(isConfirmYes('ya'), true);
  assert.equal(isConfirmYes('iya'), true);
  assert.equal(isConfirmYes('y'), true);
  assert.equal(isConfirmYes('ok gas'), false);
  assert.equal(isConfirmNo('batal'), true);
  assert.equal(isConfirmNo('nggak jadi'), true);
  assert.equal(isConfirmNo('gak'), true);
  assert.equal(isConfirmNo('halo'), false);
});

test('confirm: request -> take sekali pakai; "ya" kedua tidak mengeksekusi apa-apa', () => {
  const c = new ConfirmManager();
  const q = c.request('g1', '6281', { action: 'forget-fact', label: 'fakta "nama"', data: { target: 'nama' } });
  assert.match(q, /Yakin mau hapus/);
  assert.match(q, /fakta "nama"/);
  const pending = c.get('g1', '6281');
  assert.equal(pending.action, 'forget-fact');
  assert.equal(pending.data.target, 'nama');
  const taken = c.take('g1', '6281');
  assert.equal(taken.action, 'forget-fact');
  assert.equal(c.get('g1', '6281'), null);
  assert.equal(c.take('g1', '6281'), null); // duplikat "ya" tidak ada aksinya
});

test('confirm: pending mengunci ke pengirim + chat; batal menghapusnya; basi setelah TTL', () => {
  let clock = 0;
  const c = new ConfirmManager({ now: () => clock });
  c.request('g1', '6281', { action: 'reset-scores', label: 'semua skor kuis', data: {} });
  assert.equal(c.get('g1', '6282'), null); // pengirim lain tidak bisa
  assert.equal(c.get('g2', '6281'), null); // chat lain tidak bisa
  const cancelled = c.cancel('g1', '6281');
  assert.equal(cancelled.action, 'reset-scores');
  assert.equal(c.get('g1', '6281'), null);
  // Basi: 5 menit + 1 detik.
  c.request('g1', '6281', { action: 'delete-reminders', label: 'pengingat', data: {} });
  clock += 5 * 60 * 1000 + 1000;
  assert.equal(c.get('g1', '6281'), null);
  assert.equal(c.take('g1', '6281'), null);
});

test('confirm: bot — "lupain nama gw" minta konfirmasi; "ya" menghapus, "batal" membatalkan', async () => {
  const { AGUNG, harness } = await import('./harness.js');
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'inget ya nama gw Budi')), 'remember');
  await h.bot.idle();
  assert.match(h.texts()[0], /gue inget nama lu: Budi/);
  // Minta hapus -> pertanyaan konfirmasi, fakta BELUM terhapus.
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'lupain nama gw')), 'forget-confirm');
  await h.bot.idle();
  assert.match(h.texts()[1], /Yakin mau hapus fakta "nama gw"/);
  assert.match(h.texts()[1], /Balas \*ya\*/);
  // "ya" -> eksekusi permintaan yang dikunci itu.
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'ya')), 'confirm-yes');
  await h.bot.idle();
  assert.match(h.texts()[2], /udah gue lupain/);
  // "ya" kedua -> tidak ada aksi lagi (sekali pakai).
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'ya')), 'ai');
  await h.bot.idle();
  assert.equal(h.texts().length, 4); // balasan AI biasa, bukan hapus lagi

  // Jalur batal: simpan lagi, minta hapus, lalu "batal" -> fakta tetap ada.
  const h2 = harness();
  await h2.bot.handleMessage(h2.incoming(AGUNG, 'inget ya gw suka kopi'));
  await h2.bot.idle();
  await h2.bot.handleMessage(h2.incoming(AGUNG, 'lupain kopi'));
  await h2.bot.idle();
  assert.equal(await h2.bot.handleMessage(h2.incoming(AGUNG, 'batal')), 'confirm-no');
  await h2.bot.idle();
  assert.match(h2.texts()[2], /batal hapus/);
});
