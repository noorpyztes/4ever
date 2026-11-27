// !kuota (#1 galian): hitung panggilan AI; token HANYA kalau API mengembalikannya.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UsageTracker } from '../src/usage.js';

test('usage: belum ada data -> balasan jujur "belum ada"', () => {
  const u = new UsageTracker();
  assert.match(u.formatToday(), /Belum ada panggilan AI hari ini/);
  assert.equal(u.today().requests, 0);
});

test('usage: record per backend, token hanya kalau ada', () => {
  const u = new UsageTracker();
  u.record({ backend: 'groq', ok: true, tokens: 1234 });
  u.record({ backend: 'groq', ok: true }); // tanpa usage -> token tidak dikarang
  u.record({ backend: 'coarena', ok: false });
  const d = u.today();
  assert.equal(d.requests, 3);
  assert.equal(d.ok, 2);
  assert.equal(d.fail, 1);
  assert.equal(d.tokens, 1234); // bukan 1234 + angka karangan
  assert.equal(d.byBackend.groq.requests, 2);
  assert.equal(d.byBackend.groq.tokens, 1234);
  assert.equal(d.byBackend.coarena.requests, 1);
  const text = u.formatToday();
  assert.match(text, /Total: 3 request \(2 berhasil, 1 gagal\)/);
  assert.match(text, /Token tercatat: 1\.234/);
  assert.match(text, /groq: 2 request/);
  assert.match(text, /coarena: 1 request/);
  assert.match(text, /200\.000 token\/hari/);
});

test('usage: data lama (>7 hari) di-prune', () => {
  const u = new UsageTracker();
  const old = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  u.data[old] = { requests: 5, ok: 5, fail: 0, tokens: 0, byBackend: {} };
  u.prune();
  assert.equal(u.data[old], undefined);
  assert.equal(u.today().requests, 0);
});

test('usage: bot — !kuota menampilkan pemakaian yang tercatat (tanpa data -> jujur "belum ada")', async () => {
  const { AGUNG, harness } = await import('./harness.js');
  const empty = harness();
  assert.equal(await empty.bot.handleMessage(empty.incoming(AGUNG, '!kuota')), 'command');
  await empty.bot.idle();
  assert.match(empty.texts()[0], /Belum ada panggilan AI hari ini/);

  const u = new UsageTracker();
  u.record({ backend: 'groq', ok: true, tokens: 1234 });
  u.record({ backend: 'coarena', ok: false });
  const h = harness({ usage: u });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '!kuota')), 'command');
  await h.bot.idle();
  assert.match(h.texts()[0], /Total: 2 request \(1 berhasil, 1 gagal\)/);
  assert.match(h.texts()[0], /Token tercatat: 1\.234/);
  assert.match(h.texts()[0], /groq: 1 request/);
});
