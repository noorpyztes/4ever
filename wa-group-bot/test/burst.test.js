// Agregasi pesan beruntun (A): burst satu pengirim digabung jadi satu balasan + tag @nomor;
// pengirim berbeda tetap terpisah; command tidak tertunda/tergabung.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BurstCollector } from '../src/burst.js';
import { AGUNG, BUDI, GROUP, harness } from './harness.js';

const realWait = (ms) => new Promise((r) => setTimeout(r, ms));

test('burst: BurstCollector — batch per pengirim per chat, flush gabung baris', async () => {
  const flushed = [];
  const c = new BurstCollector({ waitMs: 10_000, onFlush: (b) => flushed.push(b) });
  c.add({ id: 1 }, { chatJid: 'g1', senderJid: '6281', senderKey: '6281', inGroup: true, text: 'halo' });
  c.add({ id: 2 }, { chatJid: 'g1', senderJid: '6281', senderKey: '6281', inGroup: true, text: 'lagi apa' });
  c.add({ id: 3 }, { chatJid: 'g1', senderJid: '6282', senderKey: '6282', inGroup: true, text: 'hai' });
  assert.equal(c.pendingCount(), 2);
  assert.equal(c.has('g1', '6281'), true);
  const batch = c.flushSender('g1', '6281');
  assert.equal(batch.text, 'halo\nlagi apa');
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].text, 'halo\nlagi apa');
  assert.equal(c.pendingCount(), 1);
  assert.equal(c.flushAll().length, 1);
  assert.equal(c.pendingCount(), 0);
});

test('burst: 3 teks beruntun dari 1 orang -> 1 balasan + tag @nomor', async () => {
  const h = harness({ burstWaitMs: 25 });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'halo')), 'burst');
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'lagi apa')), 'burst');
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'kabarmu gimana')), 'burst');
  await realWait(120); // jendela burst lewat -> timer memproses batch
  await h.bot.idle();
  assert.equal(h.sent.length, 1);
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].question, /halo\nlagi apa\nkabarmu gimana/);
  const content = h.sent[0].content;
  assert.ok(content.text.startsWith('@6281234567890 '), content.text);
  assert.deepEqual(content.mentions, [AGUNG]);
});

test('burst: 2 pengirim berbeda beruntun -> 2 balasan, tag masing-masing benar', async () => {
  const h = harness({ burstWaitMs: 25 });
  await h.bot.handleMessage(h.incoming(GROUP, 'besok libur gak?', { from: AGUNG, name: 'Agung' }));
  await h.bot.handleMessage(h.incoming(GROUP, 'kenapa kucing suka tidur?', { from: BUDI, name: 'Budi' }));
  await realWait(120);
  await h.bot.idle();
  assert.equal(h.sent.length, 2);
  assert.equal(h.asked.length, 2);
  const byMention = new Map(h.sent.map((s) => [s.content.mentions?.[0], s.content.text]));
  assert.ok(byMention.get(AGUNG)?.startsWith('@6281234567890 '));
  assert.ok(byMention.get(BUDI)?.startsWith('@6289999999999 '));
  assert.match(byMention.get(AGUNG), /besok libur gak/);
  assert.match(byMention.get(BUDI), /kenapa kucing/);
  assert.doesNotMatch(byMention.get(AGUNG), /kucing/); // pengirim tidak pernah dicampur
});

test('burst: command tidak tertunda/tergabung; batch yang menunggu diproses dulu', async () => {
  const h = harness({ burstWaitMs: 25 });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'halo')), 'burst');
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '!menu')), 'command');
  await h.bot.idle();
  assert.equal(h.sent.length, 2);
  // Command dieksekusi langsung (balasan menu duluan), balasan burst menyusul lewat antrean.
  assert.match(h.texts().join('\n'), /jawab: halo/);
  assert.match(h.texts().join('\n'), /Menu/i);
});

test('burst: pesan tunggal tetap dijawab (sekali), via idle() tanpa nunggu timer', async () => {
  const h = harness({ burstWaitMs: 25 });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'halo')), 'burst');
  await h.bot.idle(); // flush langsung, tidak perlu nunggu jendela
  assert.equal(h.sent.length, 1);
  assert.equal(h.asked.length, 1);
  assert.ok(h.sent[0].content.text.startsWith('@6281234567890 '));
});

test('burst: link download tidak diagregasi (langsung diproses)', async () => {
  const h = harness({
    burstWaitMs: 25,
    fetchVideo: async () => ({ ok: false, reason: 'unsupported' }),
  });
  const action = await h.bot.handleMessage(h.incoming(AGUNG, 'tolong https://www.tiktok.com/@x/video/123'));
  assert.equal(action, 'download');
  await h.bot.idle();
  // Download langsung jalan (tidak menunggu jendela burst); alurnya kirim ack + hasil.
  assert.ok(h.sent.length >= 1);
  assert.match(h.texts().join('\n'), /tidak bisa|gagal|maaf/i);
});
