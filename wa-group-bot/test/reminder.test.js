// Pengingat (#36): parse WIB + simpan JSON + kirim saat jatuh tempo (cek tiap menit).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isDeleteReminder, parseReminder, ReminderStore } from '../src/reminder.js';
import { AGUNG, harness } from './harness.js';

const NOW = new Date('2026-11-25T10:00:00+07:00'); // 10:00 WIB

test('reminder: parse — menit lagi relatif; jam H dalam WIB (bukan TZ server)', () => {
  const five = parseReminder('ingetin gw 5 menit lagi minum air', { now: NOW });
  assert.equal(five.at.toISOString(), '2026-11-25T03:05:00.000Z');
  assert.equal(five.message, 'minum air');
  // Jam 7 sudah lewat (sekarang 10:00 WIB) -> besok 07:00 WIB = 00:00 UTC.
  const seven = parseReminder('ingetin gw jam 7 minum obat', { now: NOW });
  assert.equal(seven.at.toISOString(), '2026-11-26T00:00:00.000Z');
  assert.equal(seven.message, 'minum obat');
  const tomorrow = parseReminder('ingetin gw besok jam 7 bangun', { now: NOW });
  assert.equal(tomorrow.at.toISOString(), '2026-11-26T00:00:00.000Z');
  const halfPast = parseReminder('ingetin gw jam 7:30 makan', { now: NOW });
  assert.equal(halfPast.at.toISOString(), '2026-11-26T00:30:00.000Z');
  // Jam 12 masih di depan hari ini -> 12:00 WIB = 05:00 UTC.
  const noon = parseReminder('ingetin gw jam 12 makan siang', { now: NOW });
  assert.equal(noon.at.toISOString(), '2026-11-25T05:00:00.000Z');
  assert.equal(parseReminder('halo apa kabar', { now: NOW }), null);
  assert.deepEqual(parseReminder('ingetin gw jam 25 ngaco', { now: NOW }), { error: 'format' });
  assert.equal(isDeleteReminder('hapus pengingat'), true);
  assert.equal(isDeleteReminder('hapus pengingat minum'), true);
  assert.equal(isDeleteReminder('halo'), false);
});

test('reminder: store — add/due/ofSender/removeSender, due menghapus dari daftar', () => {
  const store = new ReminderStore();
  const r1 = store.add({ chatJid: 'g1', senderKey: '6281', senderName: 'Agung', at: 1000, message: 'minum' });
  store.add({ chatJid: 'g1', senderKey: '6281', senderName: 'Agung', at: 5000, message: 'makan' });
  store.add({ chatJid: 'g1', senderKey: '6282', senderName: 'Budi', at: 1000, message: 'tidur' });
  assert.equal(r1.id, 1);
  assert.deepEqual(store.due(999), []);
  assert.equal(store.due(1000).length, 2);
  assert.equal(store.due(1000).length, 0); // sudah terhapus, tidak terkirim dua kali
  assert.equal(store.ofSender('g1', '6281').length, 1);
  assert.equal(store.removeSender('g1', '6281', 'makan'), 1);
  assert.equal(store.ofSender('g1', '6281').length, 0);
  assert.equal(store.ofSender('g1', '6282').length, 0); // sudah due tadi
});

test('reminder: bot — "ingetin 1 menit lagi" disimpan, checkDueReminders mengirim saat tiba', async () => {
  const h = harness();
  const action = await h.bot.handleMessage(h.incoming(AGUNG, 'ingetin gw 1 menit lagi minum air'));
  assert.equal(action, 'reminder');
  await h.bot.idle();
  assert.equal(h.texts().length, 1);
  assert.match(h.texts()[0], /minum air/);
  assert.match(h.texts()[0], /1 menit|WIB/);
  // Belum waktunya: tidak terkirim.
  assert.equal(await h.bot.checkDueReminders(), 0);
  // 61 detik kemudian: terkirim sekali.
  h.tick(61_000);
  assert.equal(await h.bot.checkDueReminders(), 1);
  assert.equal(h.texts().filter((t) => t.includes('⏰ pengingat')).length, 1);
  assert.equal(await h.bot.checkDueReminders(), 0); // tidak dobel
});
