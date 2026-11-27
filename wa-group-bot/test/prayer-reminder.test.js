// Pengingat sholat (#8): tiap waktu sholat, meme + sarkas + tag semua anggota grup.
// Sekali sehari per grup, grace window 15 menit, nyala default, bisa dimatikan per grup.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PRAYER_GRACE_MINUTES,
  PRAYER_ORDER,
  PRAYER_REMINDER_LINES,
  PrayerReminderManager,
  buildPrayerReminder,
  pickVariant,
  wibMinutes,
} from '../src/prayer-reminder.js';

const TIMINGS = { Subuh: '04:30', Dzuhur: '11:50', Ashar: '15:10', Maghrib: '17:55', Isya: '19:05' };
const GROUP_A = '120363000000000001@g.us';
const GROUP_B = '120363000000000002@g.us';
const ALI = '6281111111111@s.whatsapp.net';
const BUDI = '6282222222222@s.whatsapp.net';

// 19:05 WIB = 12:05 UTC. 25 Nov 2026.
const atUtc = (h, m) => new Date(Date.UTC(2026, 10, 25, h, m, 0));
const isya = () => atUtc(12, 5);

const fakeFetch = async () => ({ ok: true, city: 'Tegal', date: '25 Nov 2026', timings: TIMINGS });

// Store memori bersama (simulasi file: state tahan "restart" kalau manager dibuat ulang).
const memoryStore = () => {
  let data = null;
  return {
    read: () => data,
    save: (d) => { data = JSON.parse(JSON.stringify(d)); },
    flush: () => {},
  };
};

test('pengingat sholat: wibMinutes + duePrayers (tepat waktu, grace 15 mnt, lewat grace tidak)', () => {
  const m = new PrayerReminderManager({ fetchPrayer: fakeFetch });
  assert.equal(PRAYER_GRACE_MINUTES, 15);
  assert.equal(wibMinutes(isya()), 19 * 60 + 5);
  assert.deepEqual(m.duePrayers(isya(), TIMINGS), ['Isya']); // tepat 19:05
  assert.deepEqual(m.duePrayers(atUtc(12, 19), TIMINGS), ['Isya']); // 19:19, 14 mnt lewat
  assert.deepEqual(m.duePrayers(atUtc(12, 20), TIMINGS), []); // 19:20, 15 mnt lewat — habis
  assert.deepEqual(m.duePrayers(atUtc(12, 4), TIMINGS), []); // 19:04, belum tiba
  assert.deepEqual(m.duePrayers(atUtc(10, 55), TIMINGS), ['Maghrib']); // 17:55 tepat
});

test('pengingat sholat: TIDAK ADA ancaman neraka di kalimat mana pun', () => {
  for (const prayer of PRAYER_ORDER) {
    assert.equal(PRAYER_REMINDER_LINES[prayer].length, 3, `${prayer} harus punya 3 variasi`);
    for (const line of PRAYER_REMINDER_LINES[prayer]) {
      assert.doesNotMatch(line, /neraka/i, `${prayer}: kalimat mengandung neraka`);
      assert.doesNotMatch(line, /masuk neraka/i);
      assert.ok(line.includes('{time}'), `${prayer}: kalimat harus menyebut jam`);
    }
  }
});

test('pengingat sholat: pickVariant deterministik per tanggal, buildPrayerReminder ngetag semua', () => {
  assert.equal(pickVariant('Isya', '2026-11-25'), pickVariant('Isya', '2026-11-25'));
  assert.ok(PRAYER_REMINDER_LINES.Isya.includes(pickVariant('Isya', '2026-11-25')));
  const { text, mentions } = buildPrayerReminder({ prayer: 'Isya', time: '19:05', date: '2026-11-25', participants: [ALI, BUDI] });
  assert.match(text, /^\n?🕌 \*Isya — 19:05 WIB\*/);
  assert.ok(text.includes('@6281111111111'), 'teks harus ada @nomor anggota');
  assert.ok(text.includes('@6282222222222'));
  assert.deepEqual(mentions, [ALI, BUDI]);
  const noMembers = buildPrayerReminder({ prayer: 'Isya', time: '19:05', date: '2026-11-25', participants: [] });
  assert.deepEqual(noMembers.mentions, []);
  assert.ok(!noMembers.text.includes('@62'), 'tanpa anggota, tanpa baris @');
});

test('pengingat sholat: default nyala semua grup, bisa dimatikan per grup', () => {
  const m = new PrayerReminderManager({ fetchPrayer: fakeFetch });
  assert.equal(m.isEnabled(GROUP_A), true);
  m.disable(GROUP_A);
  assert.equal(m.isEnabled(GROUP_A), false);
  assert.equal(m.isEnabled(GROUP_B), true); // grup lain tidak kena
  m.enable(GROUP_A);
  assert.equal(m.isEnabled(GROUP_A), true);
});

test('pengingat sholat: check kirim 1x per grup per waktu, dedupe di tick berikut', async () => {
  const store = memoryStore();
  const m = new PrayerReminderManager({ store, fetchPrayer: fakeFetch });
  const sent = [];
  const send = async (jid, content) => { sent.push({ jid, ...content }); };
  const listGroups = async () => [
    { jid: GROUP_A, participants: [ALI, BUDI] },
    { jid: GROUP_B, participants: [ALI] },
  ];
  assert.equal(await m.check(isya(), { send, listGroups }), 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].jid, GROUP_A);
  assert.deepEqual(sent[0].mentions, [ALI, BUDI]);
  assert.match(sent[0].text, /Isya/);
  // Tick berikutnya (masih dalam grace window): tidak kirim lagi.
  assert.equal(await m.check(atUtc(12, 6), { send, listGroups }), 0);
  assert.equal(sent.length, 2);
});

test('pengingat sholat: grup yang dimatikan dilewati; gagal fetch = 0 tanpa kirim', async () => {
  const m = new PrayerReminderManager({ fetchPrayer: fakeFetch });
  m.disable(GROUP_B);
  const sent = [];
  const listGroups = async () => [
    { jid: GROUP_A, participants: [ALI] },
    { jid: GROUP_B, participants: [ALI] },
  ];
  assert.equal(await m.check(isya(), { send: async (jid, c) => sent.push({ jid, ...c }), listGroups }), 1);
  assert.equal(sent[0].jid, GROUP_A);

  const broken = new PrayerReminderManager({ fetchPrayer: async () => ({ ok: false }) });
  let called = 0;
  assert.equal(await broken.check(isya(), { send: async () => { called += 1; }, listGroups }), 0);
  assert.equal(called, 0);
});

test('pengingat sholat: state tahan restart (manager baru, store sama) + kirim ulang besok', async () => {
  const store = memoryStore();
  const listGroups = async () => [{ jid: GROUP_A, participants: [ALI] }];
  const sent = [];
  const send = async (jid, content) => { sent.push({ jid, ...content }); };
  const m1 = new PrayerReminderManager({ store, fetchPrayer: fakeFetch });
  assert.equal(await m1.check(isya(), { send, listGroups }), 1);
  // "Restart": manager baru baca store yang sama — Isya hari ini sudah terkirim.
  const m2 = new PrayerReminderManager({ store, fetchPrayer: fakeFetch });
  assert.equal(await m2.check(atUtc(12, 7), { send, listGroups }), 0);
  // Besok Isya bisa lagi.
  const tomorrow = new Date(Date.UTC(2026, 10, 26, 12, 5, 0));
  assert.equal(await m2.check(tomorrow, { send, listGroups }), 1);
  assert.equal(sent.length, 2);
});

test('pengingat sholat: gagal kirim satu grup tidak menandai terkirim (retry menit berikut)', async () => {
  const m = new PrayerReminderManager({ fetchPrayer: fakeFetch });
  const listGroups = async () => [{ jid: GROUP_A, participants: [ALI] }];
  let tries = 0;
  const flaky = async () => { tries += 1; throw new Error('putus'); };
  assert.equal(await m.check(isya(), { send: flaky, listGroups }), 0);
  assert.equal(m.wasSent(GROUP_A, '2026-11-25', 'Isya'), false);
  // Menit berikut (masih grace) berhasil — terkirim.
  assert.equal(await m.check(atUtc(12, 6), { send: async () => {}, listGroups }), 1);
  assert.equal(tries, 1);
});

test('pengingat sholat: daftar grup di-cache (listGroups 1x untuk 2 tick berurutan)', async () => {
  const m = new PrayerReminderManager({ fetchPrayer: fakeFetch });
  let calls = 0;
  const listGroups = async () => { calls += 1; return [{ jid: GROUP_A, participants: [ALI] }]; };
  const send = async () => {};
  assert.equal(await m.check(isya(), { send, listGroups }), 1);
  assert.equal(await m.check(atUtc(12, 6), { send, listGroups }), 0); // dedupe, tapi due masih ada -> listGroups terpanggil?
  assert.equal(calls, 1, 'daftar grup harus dari cache di tick kedua');
});
