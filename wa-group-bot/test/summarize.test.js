// Ringkas obrolan (#30): 50 pesan terakhir -> AI; grup sepi (<5 pesan) -> balasan jujur.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSummarizeRequest } from '../src/logic.js';
import { AGUNG, GROUP, harness } from './harness.js';

test('summarize: trigger ringkasin/rangkum/catch up', () => {
  assert.equal(isSummarizeRequest('ringkasin dong'), true);
  assert.equal(isSummarizeRequest('rangkum obrolan ini'), true);
  assert.equal(isSummarizeRequest('ringkas obrolan'), true);
  assert.equal(isSummarizeRequest('catch up dong'), true);
  assert.equal(isSummarizeRequest('tadi ngomongin apa'), true);
  assert.equal(isSummarizeRequest('halo apa kabar'), false);
});

test('summarize: grup sepi (<5 pesan) -> "tidak ada yang perlu diringkas"', async () => {
  let summarized = 0;
  const h = harness({ summarize: async () => { summarized += 1; return { ok: true, text: 'ringkasan' }; } });
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'ringkasin dong', { from: AGUNG, name: 'Agung' })), 'summarize');
  await h.bot.idle();
  assert.equal(summarized, 0);
  assert.match(h.texts()[0], /tidak ada|sepi|belum ada/i);
});

test('summarize: 50 pesan terakhir dikirim ke AI, balasan ringkasan dikirim', async () => {
  let gotLines = null;
  const h = harness({
    summarize: async (lines) => { gotLines = lines; return { ok: true, text: '• Persib menang\n• Harga emas naik' }; },
  });
  // 6 pesan obrolan di DM (masing-masing dijawab AI tiruan, masuk riwayat).
  for (let i = 1; i <= 6; i += 1) {
    await h.bot.handleMessage(h.incoming(AGUNG, `pesan obrolan ke-${i} tentang Persib`));
  }
  await h.bot.idle();
  const before = h.texts().length;
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'ringkasin dong')), 'summarize');
  await h.bot.idle();
  assert.ok(gotLines);
  assert.ok(gotLines.length >= 5, `baris ringkasan: ${gotLines.length}`);
  assert.ok(gotLines.some((l) => l.includes('Persib')), gotLines.join(' | '));
  assert.equal(h.texts().length, before + 1);
  assert.match(h.texts()[h.texts().length - 1], /Persib menang/);
});

test('summarize: AI gagal -> balasan error jujur (bukan ringkasan karangan)', async () => {
  const h = harness({ summarize: async () => ({ ok: false }) });
  for (let i = 1; i <= 6; i += 1) await h.bot.handleMessage(h.incoming(AGUNG, `pesan ke-${i}`));
  await h.bot.idle();
  await h.bot.handleMessage(h.incoming(AGUNG, 'rangkum dong'));
  await h.bot.idle();
  assert.match(h.texts()[h.texts().length - 1], /tidak bisa|gagal/i);
});
