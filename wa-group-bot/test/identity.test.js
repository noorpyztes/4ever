// Identitas bot (Afis 16:32): "siapa lu" -> "gw jirayut" + kirim foto assets/jirayut.jpg.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { isIdentityRequest } from '../src/logic.js';
import { AGUNG, GROUP, harness } from './harness.js';

const TRIGGERS = [
  'siapa lu', 'siapa elu', 'lu siapa', 'elu siapa', 'kamu siapa',
  'siapa kamu', 'nama lu siapa', 'siapa jirayut', 'who are you',
];

test('identity: semua 9 trigger dikenali; kalimat biasa bukan', () => {
  for (const t of TRIGGERS) assert.equal(isIdentityRequest(t), true, t);
  assert.equal(isIdentityRequest('Siapa Lu?'), true);
  assert.equal(isIdentityRequest('siapa presiden kita'), false);
  assert.equal(isIdentityRequest('siapa yang menang'), false);
  assert.equal(isIdentityRequest('halo jirayut'), false);
  assert.equal(isIdentityRequest('lu siapa sih sebenernya'), true);
});

test('identity: file assets/jirayut.jpg ada di repo dan berupa JPEG', () => {
  const path = join(process.cwd(), 'assets', 'jirayut.jpg');
  const stat = statSync(path);
  assert.ok(stat.size > 10_000, `ukuran foto: ${stat.size}`);
  const buf = readFileSync(path);
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
  assert.equal(buf[2], 0xff); // magic bytes JPEG
});

test('identity: bot membalas teks + kirim foto (DM dan grup dengan trigger)', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'siapa lu')), 'identity');
  await h.bot.idle();
  assert.match(h.texts()[0], /gw jirayut/i);
  const images = h.sent.filter((s) => s.content.image);
  assert.equal(images.length, 1);
  assert.ok(Buffer.isBuffer(images[0].content.image));
  assert.ok(images[0].content.image.length > 10_000);
  assert.equal(images[0].content.caption, 'Nih gue 😎');
  // Grup: "siapa lu" juga dijawab (trigger eksplisit, tanpa kata "jirayut").
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'eh siapa lu', { from: AGUNG, name: 'Agung' })), 'identity');
  await h.bot.idle();
  assert.equal(h.sent.filter((s) => s.content.image).length, 2);
});
