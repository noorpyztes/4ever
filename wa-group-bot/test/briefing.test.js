// Briefing pagi (#2 galian, modifikasi Afis): JADWAL SHOLAT SAJA (Tegal), tanpa cuaca/kurs/BNB.
// Kirim 07:00 WIB, bisa dimatikan per grup, sekali sehari, jam bisa diubah.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BRIEFING_DEFAULT_HOUR, BriefingManager, buildBriefing, makeBriefing } from '../src/briefing.js';
import { wibDate } from '../src/journal.js';

const TIMINGS = { Subuh: '04:30', Dzuhur: '11:50', Ashar: '15:10', Maghrib: '17:55', Isya: '19:05' }; // kunci Indonesia, seperti hasil fetchPrayerTimes
const CHAT = '120363000000000001@g.us';

// 07:00 WIB = 00:00 UTC.
const morning = (hourUtc = 0) => new Date(Date.UTC(2026, 10, 25, hourUtc, 0, 0));

test('briefing: default jam 07:00, enable/disable per chat, jam bisa diubah', () => {
  const b = new BriefingManager();
  assert.equal(BRIEFING_DEFAULT_HOUR, 7);
  assert.equal(b.isEnabled(CHAT), false);
  assert.equal(b.hour(CHAT), 7);
  b.enable(CHAT);
  assert.equal(b.isEnabled(CHAT), true);
  assert.equal(b.hour(CHAT), 7);
  b.setHour(CHAT, 8);
  assert.equal(b.hour(CHAT), 8);
  assert.equal(b.setHour(CHAT, 25), null); // jam tidak valid ditolak
  assert.equal(b.hour(CHAT), 8);
  b.disable(CHAT);
  assert.equal(b.isEnabled(CHAT), false);
  assert.equal(b.hour(CHAT), 8); // jam tersimpan meski dimatikan
});

test('briefing: dueChats hanya jam cocok + belum terkirim hari ini (sekali sehari)', () => {
  const b = new BriefingManager();
  b.enable(CHAT); // jam 07:00
  b.enable('120363000000000002@g.us', 8);
  assert.deepEqual(b.dueChats(morning(0)), [CHAT]); // 07:00 WIB
  assert.deepEqual(b.dueChats(morning(1)), ['120363000000000002@g.us']); // 08:00 WIB
  b.markSent(CHAT, morning(0));
  assert.deepEqual(b.dueChats(morning(0)), []); // sudah terkirim hari ini
  // Besok pagi bisa lagi.
  assert.deepEqual(b.dueChats(new Date(Date.UTC(2026, 10, 26, 0, 0, 0))), [CHAT]);
});

test('briefing: teks briefing berisi jadwal sholat Tegal + candaan, tanpa cuaca/kurs/BNB', () => {
  const text = buildBriefing({ city: 'Tegal', date: '25 Nov 2026', timings: TIMINGS });
  assert.match(text, /Tegal/);
  assert.match(text, /Subuh.*04:30/);
  assert.match(text, /Maghrib.*17:55/);
  assert.match(text, /Isya.*19:05/);
  assert.doesNotMatch(text, /cuaca|hujan|°C/i);
  assert.doesNotMatch(text, /kurs|rupiah|USD|BNB/i);
});

test('briefing: makeBriefing pakai fetchPrayer mock; gagal -> { ok: false }', async () => {
  const ok = await makeBriefing({
    fetchPrayer: async () => ({ ok: true, city: 'Tegal', date: '25 Nov 2026', timings: TIMINGS }),
  });
  assert.equal(ok.ok, true);
  assert.match(ok.text, /Subuh/);
  const fail = await makeBriefing({ fetchPrayer: async () => ({ ok: false }) });
  assert.equal(fail.ok, false);
});

test('briefing: bot — !briefing on/off/jam/status + checkBriefings kirim sekali sehari', async () => {
  const { AGUNG, harness } = await import('./harness.js');
  const h = harness({
    makeBriefingText: async () => ({ ok: true, text: '🌅 Jadwal Sholat Tegal — Subuh 04:30' }),
  });
  // Status awal: mati.
  assert.equal(await h.bot.handleMessage(h.incoming(CHAT, '!briefing status', { from: AGUNG, name: 'Agung' })), 'briefing');
  await h.bot.idle();
  assert.match(h.texts()[0], /Briefing pagi mati/);
  // Nyalakan + ubah jam ke 08:00.
  await h.bot.handleMessage(h.incoming(CHAT, '!briefing on', { from: AGUNG, name: 'Agung' }));
  await h.bot.idle();
  assert.match(h.texts()[1], /briefing pagi nyala/i);
  assert.equal(await h.bot.handleMessage(h.incoming(CHAT, '!briefing jam 8', { from: AGUNG, name: 'Agung' })), 'briefing');
  await h.bot.idle();
  assert.match(h.texts()[2], /08:00/);
  // Bukan jamnya (07:00 WIB) -> tidak terkirim.
  assert.equal(await h.bot.checkBriefings(new Date(Date.UTC(2026, 10, 25, 0, 0, 0))), 0);
  // Jam 08:00 WIB -> terkirim sekali, kedua kalinya tidak.
  assert.equal(await h.bot.checkBriefings(new Date(Date.UTC(2026, 10, 25, 1, 0, 0))), 1);
  assert.equal(await h.bot.checkBriefings(new Date(Date.UTC(2026, 10, 25, 1, 5, 0))), 0);
  assert.match(h.texts()[3], /Jadwal Sholat Tegal/);
  // Matikan -> besok tidak terkirim.
  await h.bot.handleMessage(h.incoming(CHAT, '!briefing off', { from: AGUNG, name: 'Agung' }));
  await h.bot.idle();
  assert.match(h.texts()[4], /briefing pagi.*mati|matiin/i);
  assert.equal(await h.bot.checkBriefings(new Date(Date.UTC(2026, 10, 26, 1, 0, 0))), 0);
});
