// Tombol quick-reply (Baileys 7): payload buttonsMessage + relayMessage; tap kembali sebagai perintah.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildButtonsMessage, extractButtonTap, MAX_BUTTONS, MENU_BUTTONS, TOKEN_BUTTONS } from '../src/buttons.js';
import { decide } from '../src/logic.js';

const BASE = {
  chatJid: '6281234567890@s.whatsapp.net', text: '', fromMe: false,
  senderJid: '6281234567890@s.whatsapp.net', botJids: [], quotedSenderJid: null,
  mentionedJids: [], messageTimestamp: 1_800_000_000, now: 1_800_000_000_000,
};

test('buttons: buildButtonsMessage — maks 3 tombol, label pendek, bentuk buttonsMessage', () => {
  assert.equal(MAX_BUTTONS, 3);
  assert.equal(MENU_BUTTONS.length, 3);
  assert.equal(TOKEN_BUTTONS.length, 2);
  for (const b of [...MENU_BUTTONS, ...TOKEN_BUTTONS]) assert.ok(b.label.length <= 20, b.label);
  const msg = buildButtonsMessage('Pilih:', MENU_BUTTONS);
  assert.equal(msg.buttonsMessage.contentText, 'Pilih:');
  assert.equal(msg.buttonsMessage.buttons.length, 3);
  assert.equal(msg.buttonsMessage.buttons[0].buttonId, '!token');
  assert.equal(msg.buttonsMessage.buttons[0].buttonText.displayText, 'Harga token');
  assert.equal(msg.buttonsMessage.buttons[0].type, 1);
  assert.equal(msg.buttonsMessage.headerType, 1);
  // Lebih dari 3 tombol dipotong.
  const four = buildButtonsMessage('x', [
    { id: '!a', label: 'A' }, { id: '!b', label: 'B' }, { id: '!c', label: 'C' }, { id: '!d', label: 'D' },
  ]);
  assert.equal(four.buttonsMessage.buttons.length, 3);
});

test('buttons: extractButtonTap membaca buttonsResponseMessage + template + interactive', () => {
  const content = { buttonsResponseMessage: { selectedButtonId: '!token', selectedDisplayText: 'Harga token' } };
  assert.equal(extractButtonTap(content), '!token');
  assert.equal(extractButtonTap({ templateButtonReplyMessage: { selectedId: '!menu' } }), '!menu');
  assert.equal(extractButtonTap({ interactiveResponseMessage: { body: { text: '!promo' } } }), '!promo');
  assert.equal(extractButtonTap({ conversation: 'halo' }), ''); // bukan tap -> string kosong
  assert.equal(extractButtonTap(null), '');
});

test('buttons: tap tombol di-routing decide() seperti perintah yang diketik', () => {
  // Tap "Harga token" (buttonId !token) -> command token; tap "Menu" -> command menu.
  const tapToken = { buttonsResponseMessage: { selectedButtonId: '!token', selectedDisplayText: 'Harga token' } };
  assert.equal(decide({ ...BASE, text: extractButtonTap(tapToken) }).action, 'command');
  assert.equal(decide({ ...BASE, text: extractButtonTap(tapToken) }).command, 'token');
  const tapMenu = { buttonsResponseMessage: { selectedButtonId: '!menu', selectedDisplayText: 'Menu' } };
  assert.equal(decide({ ...BASE, text: extractButtonTap(tapMenu) }).command, 'menu');
  const tapPromo = { buttonsResponseMessage: { selectedButtonId: '!promo', selectedDisplayText: 'Promo' } };
  assert.equal(decide({ ...BASE, text: extractButtonTap(tapPromo) }).command, 'promo');
});

test('buttons: bot — !menu tanpa relayMessage -> fallback teks biasa; dengan relay -> tombol terkirim', async () => {
  const { AGUNG, harness } = await import('./harness.js');
  // Sock harness tidak punya relayMessage -> fallback teks.
  const plain = harness();
  assert.equal(await plain.bot.handleMessage(plain.incoming(AGUNG, '!menu')), 'command');
  await plain.bot.idle();
  assert.equal(plain.sent.length, 1);
  assert.match(plain.texts()[0], /Menu Jirayut/);
  assert.equal(plain.logs.filter((l) => l.includes('tombol')).length, 0);

  // Dengan relayMessage -> tombol dikirim lewat relay, bukan sendMessage biasa.
  const relayed = [];
  const h = harness();
  h.sock.relayMessage = async (jid, message, opts) => {
    relayed.push({ jid, message, opts });
    return { key: { id: 'R1' } };
  };
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '!menu')), 'command');
  await h.bot.idle();
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].jid, AGUNG);
  const buttons = relayed[0].message.buttonsMessage;
  assert.equal(buttons.contentText.includes('Menu'), true);
  assert.equal(buttons.buttons.length, 3);
  assert.equal(buttons.buttons[0].buttonId, '!token');
  // Tidak ada teks biasa yang terkirim (tombol menggantikannya).
  assert.equal(h.sent.length, 0);
  // Tap tombol yang diterima bot -> command yang sama seperti diketik.
  const tap = h.incoming(AGUNG, '', { message: { buttonsResponseMessage: { selectedButtonId: '!token', selectedDisplayText: 'Harga token' } } });
  assert.equal(await h.bot.handleMessage(tap), 'command');
  await h.bot.idle();
});
