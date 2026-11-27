import assert from 'node:assert/strict';
import { test } from 'node:test';

import { askVision } from '../src/ai.js';
import { COARENA_URL, VISION_ERROR_REPLY, VISION_MODEL, VISION_TOO_BIG_REPLY } from '../src/config.js';
import { decide } from '../src/logic.js';
import { buildVisionMessages, isRateRequest, isVisionRequest, visionMode, visionSizeOk } from '../src/vision.js';

const GROUP = '120363000000000000@g.us';
const DM = '6281234567890@s.whatsapp.net';
const USER = '6281234567890@s.whatsapp.net';
const NOW = 1_800_000_000_000;
const fresh = Math.floor(NOW / 1000) - 10;
const base = { chatJid: GROUP, fromMe: false, senderJid: USER, botJids: [], messageTimestamp: fresh, now: NOW };

test('isVisionRequest: captions that ask about the photo', () => {
  for (const t of ['ini apa', 'rate dong', 'nilai dong', 'cakep ga', 'cakep banget pemandangannya', 'baca ini', 'di foto ini ada apa', 'menurut lu gimana', 'deskripsikan dong']) {
    assert.equal(isVisionRequest(t), true, t);
  }
  for (const t of ['halo semua', 'pemandangan sore ini', 'udah makan belum', '', null]) {
    assert.equal(isVisionRequest(t), false, String(t));
  }
});

test('isRateRequest and visionMode', () => {
  assert.equal(isRateRequest('rate dong'), true);
  assert.equal(isRateRequest('nilai foto ini'), true);
  assert.equal(isRateRequest('cakep ga'), true);
  assert.equal(isRateRequest('ini apa'), false);
  assert.equal(visionMode('rate dong'), 'rate');
  assert.equal(visionMode('ini apa'), 'ask');
});

test('buildVisionMessages: system + user with text and base64 image', () => {
  const messages = buildVisionMessages({ question: 'ini apa', imageBase64: 'aGVsbG8=', mimetype: 'image/jpeg', mode: 'ask' });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  const user = messages[1];
  assert.equal(user.role, 'user');
  assert.deepEqual(user.content[0], { type: 'text', text: 'ini apa' });
  assert.equal(user.content[1].image_url.url, 'data:image/jpeg;base64,aGVsbG8=');
  const rate = buildVisionMessages({ question: 'rate dong', imageBase64: 'eA==', mode: 'rate' });
  assert.match(rate[0].content, /1-10/);
});

test('visionSizeOk: empty and oversized buffers are rejected', () => {
  assert.equal(visionSizeOk(Buffer.alloc(100)), true);
  assert.equal(visionSizeOk(Buffer.alloc(0)), false);
  assert.equal(visionSizeOk(Buffer.alloc(9 * 1024 * 1024)), false);
  assert.equal(visionSizeOk(null), false);
  assert.equal(visionSizeOk('bukan-buffer'), false);
});

test('decide: a sticker is ignored, with or without a trigger (Afis 26 Nov 2026)', () => {
  const d = decide({ ...base, text: '', hasSticker: true, random: () => 0 });
  assert.deepEqual(d, { action: 'ignore', reason: 'sticker' });
});

test('decide: photo + question caption in a group goes to vision', () => {
  const d = decide({ ...base, text: 'ini apa', hasImage: true });
  assert.equal(d.action, 'vision');
  assert.equal(d.question, 'ini apa');
  assert.equal(d.mode, 'ask');
});

test('decide: photo + "rate dong" caption in a group goes to vision in rate mode', () => {
  const d = decide({ ...base, text: 'rate dong', hasImage: true });
  assert.equal(d.action, 'vision');
  assert.equal(d.mode, 'rate');
});

test('decide: photo + plain caption in a group goes to vision too (balas semua)', () => {
  const d = decide({ ...base, text: 'halo semua', hasImage: true });
  assert.equal(d.action, 'vision');
  assert.equal(d.mode, 'ask');
});

test('decide: bare photo in a DM is described, in a group it is ignored', () => {
  const dm = decide({ ...base, chatJid: DM, text: '', hasImage: true });
  assert.equal(dm.action, 'vision');
  assert.equal(dm.mode, 'ask');
  const group = decide({ ...base, text: '', hasImage: true });
  assert.equal(group.action, 'ignore');
});

test('decide: photo + "kirim foto prabowo" still sends the fixed portrait, not vision', () => {
  const d = decide({ ...base, text: 'kirim foto prabowo', hasImage: true });
  assert.equal(d.action, 'photo');
  assert.equal(d.subject, 'Prabowo Subianto');
});

test('askVision: posts the photo to Coarena vision only', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ choices: [{ message: { content: ' 8/10, cakep bro ' } }] }) };
  };
  const result = await askVision({ imageBase64: 'aGVsbG8=', mimetype: 'image/jpeg', question: 'rate dong', mode: 'rate', apiKey: 'coarena-test-key', fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.text, '8/10, cakep bro');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, COARENA_URL);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer coarena-test-key');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, VISION_MODEL);
  assert.equal(body.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,aGVsbG8=');
});

test('askVision: Coarena failure is reported, never retried elsewhere', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500 });
  const result = await askVision({ imageBase64: 'eA==', question: 'ini apa', apiKey: 'coarena-test-key', fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.configured, true);
});

test('askVision: rate limit is flagged busy', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429 });
  const result = await askVision({ imageBase64: 'eA==', question: 'ini apa', apiKey: 'coarena-test-key', fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.busy, true);
});

test('askVision: no key means not configured', async () => {
  const result = await askVision({ imageBase64: 'eA==', question: 'ini apa', apiKey: '   ', fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(result.ok, false);
  assert.equal(result.configured, false);
});

// Keep the reply constants referenced so a rename breaks the test, not the bot.
test('vision reply constants are non-empty', () => {
  assert.ok(VISION_ERROR_REPLY.length > 0);
  assert.ok(VISION_TOO_BIG_REPLY.length > 0);
});
