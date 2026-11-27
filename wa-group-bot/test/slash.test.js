// Canned responses (fitur 5): perintah "/" + placeholder {nama} {tanggal} {jam}.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseSlashCommand, slashReply } from '../src/logic.js';
import { AGUNG, harness } from './harness.js';

test('slash: parse + reply — harga/promo/musik/jam/tanggal/sapa', () => {
  assert.equal(parseSlashCommand('/harga'), 'harga');
  assert.equal(parseSlashCommand('/promo'), 'promo');
  assert.equal(parseSlashCommand('/musik'), 'musik');
  assert.equal(parseSlashCommand('/jam'), 'jam');
  assert.equal(parseSlashCommand('/tanggal'), 'tanggal');
  assert.equal(parseSlashCommand('/sapa'), 'sapa');
  assert.equal(parseSlashCommand('/ngawur'), 'ngawur');
  assert.equal(parseSlashCommand('halo'), null);
  assert.equal(parseSlashCommand('!menu'), null);

  const harga = slashReply('harga', { senderName: 'Agung' });
  assert.match(harga, /Rp4\.000/);
  assert.match(harga, /Rp80\.000/);
  assert.match(harga, /wa\.me\/6283895952782/);
  assert.match(slashReply('promo', {}), /whatsapp\.com\/channel/);
  assert.match(slashReply('musik', {}), /4ever\.ai\.id\/musik\.html/);
  // Placeholder {nama} = nama WA pengirim.
  assert.match(slashReply('sapa', { senderName: 'Agung' }), /Hai Agung!/);
  assert.match(slashReply('sapa', { senderName: '' }), /Hai bestie!/); // tanpa nama -> 'bestie'
  // Placeholder {tanggal} + {jam} = WIB (bukan UTC server).
  assert.match(slashReply('tanggal', {}), /Rabu, 25 November 2026|November 2026/);
  assert.match(slashReply('jam', {}), /WIB/);
  assert.equal(slashReply('ngawur', {}), null);
});

test('slash: bot — /harga dan /jam dijawab langsung (bukan AI), perintah ! tetap jalan', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '/harga')), 'slash');
  await h.bot.idle();
  assert.match(h.texts()[0], /Rp4\.000/);
  assert.equal(h.asked.length, 0); // tidak panggil AI
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '/sapa')), 'slash');
  await h.bot.idle();
  assert.match(h.texts()[1], /Hai Agung!/);
  // Perintah ! tetap jalan seperti biasa.
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '!menu')), 'command');
  await h.bot.idle();
  assert.match(h.texts()[2], /Menu/i);
});
