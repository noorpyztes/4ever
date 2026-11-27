// Jurnal harian (#7 galian): ringkasan per chat, arsip 30 hari, cari hanya di chat yang sama.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JournalCollector, JournalStore, wibDate } from '../src/journal.js';

const CHAT = '120363000000000001@g.us';
const OTHER = '120363000000000002@g.us';

test('journal: collector menampung baris hari ini (maks 200), take mengosongkan', () => {
  const j = new JournalCollector({ maxMessagesPerChat: 3 });
  j.add(CHAT, { sender: 'Agung', text: 'halo' });
  j.add(CHAT, { sender: 'Budi', text: 'apa kabar' });
  j.add(CHAT, { sender: 'Agung', text: 'lagi bahas Persib' });
  j.add(CHAT, { sender: 'Budi', text: 'menang 2-1' }); // ke-4, yang pertama terbuang (maks 3)
  const bucket = j.take(CHAT);
  assert.equal(bucket.lines.length, 3);
  assert.match(bucket.lines[0], /apa kabar/);
  assert.equal(bucket.date, wibDate(new Date()));
  assert.equal(j.take(CHAT), null); // sudah diambil
});

test('journal: saveDay + yesterday + search hanya di chat yang sama', () => {
  const store = new JournalStore();
  const today = wibDate(new Date());
  const yesterdayDate = wibDate(new Date(Date.now() - 24 * 3600 * 1000));
  store.saveDay(CHAT, yesterdayDate, { summary: 'Ngobrolin Persib menang 2-1, lanjut bahas jadwal sholat.', topics: ['Persib'] });
  store.saveDay(OTHER, yesterdayDate, { summary: 'Ngobrolin harga emas naik.', topics: ['emas'] });
  const y = store.yesterday(CHAT);
  assert.match(y.summary, /Persib/);
  assert.equal(store.yesterday(OTHER).summary.includes('emas'), true);
  // !cari hanya di chat sendiri.
  assert.equal(store.search(CHAT, 'persib').length, 1);
  assert.equal(store.search(CHAT, 'persib')[0].date, yesterdayDate);
  assert.equal(store.search(CHAT, 'emas').length, 0); // ringkasan chat lain tidak bocor
  assert.equal(store.search(OTHER, 'emas').length, 1);
  assert.equal(store.search(CHAT, 'tidakada').length, 0);
  assert.equal(store.search(CHAT, '').length, 0);
  assert.equal(store.get(CHAT, today), null);
});

test('journal: arsip lebih dari 30 hari di-prune saat saveDay', () => {
  const store = new JournalStore();
  const old = wibDate(new Date(Date.now() - 40 * 24 * 3600 * 1000));
  const recent = wibDate(new Date(Date.now() - 5 * 24 * 3600 * 1000));
  store.saveDay(CHAT, old, { summary: 'lama banget', topics: [] });
  store.saveDay(CHAT, recent, { summary: 'baru', topics: [] });
  assert.equal(store.get(CHAT, old), null);
  assert.notEqual(store.get(CHAT, recent), null);
});

test('journal: bot — !kemarin dan !arsip membaca arsip chat itu saja', async () => {
  const { AGUNG, GROUP, GROUP2, harness } = await import('./harness.js');
  const store = new JournalStore();
  const yesterdayDate = wibDate(new Date(Date.now() - 24 * 3600 * 1000));
  store.saveDay(GROUP, yesterdayDate, { summary: 'Ngobrolin Persib menang 2-1.', topics: ['Persib'] });
  store.saveDay(GROUP2, yesterdayDate, { summary: 'Ngobrolin harga emas.', topics: ['emas'] });
  const h = harness({ journalStore: store });
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '!kemarin', { from: AGUNG, name: 'Agung' })), 'journal-yesterday');
  await h.bot.idle();
  assert.match(h.texts()[0], /Persib menang 2-1/);
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '!arsip persib', { from: AGUNG, name: 'Agung' })), 'journal-search');
  await h.bot.idle();
  assert.match(h.texts()[1], /Persib/);
  // !arsip di grup ini tidak menemukan topik grup lain.
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '!arsip emas', { from: AGUNG, name: 'Agung' })), 'journal-search');
  await h.bot.idle();
  assert.match(h.texts()[2], /Nggak ketemu "emas"/);
  // Grup lain melihat arsipnya sendiri (emas), bukan arsip grup pertama (Persib).
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP2, '!kemarin', { from: AGUNG, name: 'Agung' })), 'journal-yesterday');
  await h.bot.idle();
  assert.match(h.texts()[3], /harga emas/);
  assert.doesNotMatch(h.texts()[3], /Persib/);
});
