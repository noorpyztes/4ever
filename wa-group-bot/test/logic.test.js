import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RateLimiter,
  commandReply,
  containsTrigger,
  isQuestion,
  decide,
  extractMentionedJids,
  extractQuotedSender,
  parseImageRequest,
  parseMediaRequest,
  extractQuotedText,
  extractText,
  isFromBot,
  isStale,
  logLine,
  parseCommand,
  replyContent,
  extractEphemeralExpiration,
  sendOptions,
} from '../src/logic.js';
import { SentMessageStore, socketOptions } from '../src/session.js';
import { askJirayut, buildMessages, isStiffReply } from '../src/ai.js';
import { PHOTO_WIDTH, PRESIDENT_PHOTO_CAPTION, PRESIDENT_PHOTO_URL } from '../src/config.js';
import { downloadPhoto, knownPhoto, parseImageSearchRequest, parsePhotoRequest, parsePresidentPhotoRequest, photoCaption, presidentVariantQuery, resolveWikipediaPhoto, scaledWikimediaUrl } from '../src/photo.js';
import { AI_BUSY_REPLY, AI_ERROR_REPLY, NOT_CONFIGURED_REPLY, QUOTE_NO_TEXT_REPLIES, STIFF_RETRY_NOTE, SYSTEM_PROMPT } from '../src/config.js';

const GROUP = '120363000000000000@g.us';
const OTHER_GROUP = '120363999999999999@g.us';
const USER = '6281234567890@s.whatsapp.net';
const NOW = 1_800_000_000_000;
const fresh = Math.floor(NOW / 1000) - 10;

const base = { chatJid: GROUP, fromMe: false, senderJid: USER, botJids: [], messageTimestamp: fresh, now: NOW };

test('trigger word matching is case-insensitive and whole-word', () => {
  for (const t of ['jirayut apa kabar', 'Halo JIRAYUT?', 'woi Jirayut, ibukota apa', '@jirayut tolong', 'tanya dong jirayut']) {
    assert.equal(containsTrigger(t), true, t);
  }
  for (const t of ['halo semua', 'jirayutt', 'xjirayut', 'jira yut', '', null]) {
    assert.equal(containsTrigger(t), false, String(t));
  }
});

test('command parsing', () => {
  assert.equal(parseCommand('!menu'), 'menu');
  assert.equal(parseCommand('  !HELP pls'), 'help');
  assert.equal(parseCommand('!token'), 'token');
  assert.equal(parseCommand('halo !menu'), null);
  assert.equal(parseCommand('menu'), null);
});

test('command replies contain required info', () => {
  const menu = commandReply('menu');
  for (const c of ['!menu', '!help', '!token', '!promo', '!musik']) assert.ok(menu.includes(c), c);
  assert.equal(commandReply('help'), menu);

  const token = commandReply('token');
  for (const s of ['1B', 'Rp4.000', '5B', 'Rp18.500', '15B', 'Rp54.500', '31B', 'Rp80.000', 'wa.me/6283895952782']) {
    assert.ok(token.includes(s), s);
  }
  const promo = commandReply('promo');
  assert.ok(promo.includes('https://whatsapp.com/channel/0029VbE8Q4cIt5roX8IeBu0g'));
  assert.ok(promo.includes('4ever.ai.id'));
  assert.ok(commandReply('musik').includes('https://4ever.ai.id/musik.html'));
  assert.equal(commandReply('unknown'), null);
});

test('isQuestion: question mark outside links or an Indonesian question word', () => {
  for (const t of ['besok libur?', 'Siapa presiden RI', 'gimana caranya', 'harganya berapa', 'KENAPA sih', 'ada yang tau di mana?', 'udah liat (https://a.id/x)?', 'ini bener https://a.id/x?', 'siapa aja yang ikut', 'apa saja yang dibawa', 'Apa saja syaratnya', 'Siapa aja pesertanya', 'eh, kapan']) {
    assert.equal(isQuestion(t), true, t);
  }
  for (const t of ['halo semua', 'cek https://a.id/x?y=1', 'apalagi dia', 'cek a.id/x?y=1', 'buka 4ever.ai.id/musik.html?v=2 ya', 'Kita bisa mulai kapan saja', 'siapa pun boleh ikut', 'terserah mana aja', 'Siapa pun boleh', 'siapapun boleh', 'bersama kita bisa', '', null]) {
    assert.equal(isQuestion(t), false, String(t));
  }
});

test('decide: groups answer questions without the trigger word', () => {
  for (const chatJid of [GROUP, '120363999999999999@g.us']) {
    assert.equal(decide({ ...base, chatJid, text: 'siapa presiden RI?' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'kapan gajian' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'oke siap' }).action, 'ai');
  }
});

test('decide: live-info messages in a group count as addressed, no "!google" needed', () => {
  for (const chatJid of [GROUP, OTHER_GROUP]) {
    // Afis's examples: bare price words, answered with a fresh web search via the AI path.
    assert.equal(decide({ ...base, chatJid, text: 'harga bnb skrg' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'harga emas skrg' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'skor persib' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'berita terbaru' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'kurs dollar hari ini' }).action, 'currency');
    // Balas semua (Afis 26 Nov 2026): obrolan biasa di grup pun dijawab, tanpa trigger.
    assert.equal(decide({ ...base, chatJid, text: 'kemarin main bola' }).action, 'ai');
    // "lagi apa" is a question word, so it is answered — but as plain chat, WITHOUT a web
    // search (searchIntent('lagi apa') is null; see search.test.js).
    assert.equal(decide({ ...base, chatJid, text: 'lagi apa' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'halo' }).action, 'ai');
    // Stable general knowledge still goes to the AI via the question-word path, unchanged.
    assert.equal(decide({ ...base, chatJid, text: 'siapa presiden Indonesia' }).action, 'ai');
  }
  // "!foto prabowo" di grup: parser foto presiden cocok (explicit=false) tapi tanpa kata
  // tanya/trigger, jadi bukan permintaan kirim foto — jatuh ke jalur AI biasa (dijawab).
  assert.equal(decide({ ...base, text: '!foto prabowo' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: '6281234567890@s.whatsapp.net', senderJid: '6281234567890@s.whatsapp.net', text: 'foto prabowo' }).action, 'photo');
});

test('decide: balas semua — every group text is answered, no "jirayut" needed (Afis 26 Nov 2026)', () => {
  for (const chatJid of [GROUP, OTHER_GROUP]) {
    assert.equal(decide({ ...base, chatJid, text: 'jirayut siapa presiden RI?' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'halo semua' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'jirayut halo' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'mantap banget' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'wkwk' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: 'anjay' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, text: '😂' }).action, 'ai');
  }
});

test('decide: balas semua — yang tetap tidak dibalas: pesan bot sendiri, stiker, media tanpa teks', () => {
  // Pesan bot sendiri (fromMe / nomor bot / JID bot di botJids).
  assert.equal(decide({ ...base, fromMe: true, text: 'halo semua' }).reason, 'self');
  assert.equal(decide({ ...base, senderJid: '62881080031261@s.whatsapp.net', text: 'halo semua' }).reason, 'self');
  // Stiker: tanpa teks maupun me-reply pesan bot.
  assert.deepEqual(decide({ ...base, hasSticker: true, text: '' }), { action: 'ignore', reason: 'sticker' });
  assert.deepEqual(
    decide({ ...base, hasSticker: true, text: '', quotedSenderJid: '62881080031261@s.whatsapp.net' }),
    { action: 'ignore', reason: 'sticker' },
  );
  // Media tanpa teks di grup: foto polos tetap diabaikan (di DM tetap dijawab vision).
  assert.deepEqual(decide({ ...base, hasImage: true, text: '' }), { action: 'ignore', reason: 'no-text' });
  assert.equal(decide({ ...base, chatJid: USER, senderJid: USER, hasImage: true, text: '' }).action, 'vision');
});

test('nyambung: history lines land in the AI prompt as <riwayat_chat>', () => {
  const history = ['Agung: siapa presiden Indonesia?', 'Jirayut: Prabowo Subianto, wakilnya Gibran.'];
  const msgs = buildMessages({ question: 'umurnya berapa?', senderName: 'Agung', history });
  const hist = msgs.find((m) => m.content.includes('<riwayat_chat>'));
  assert.ok(hist, 'riwayat harus ikut ke prompt');
  assert.ok(hist.content.includes('siapa presiden Indonesia?'));
  assert.ok(hist.content.includes('Prabowo Subianto'));
  assert.equal(msgs.at(-1).content, 'Agung: umurnya berapa?');
});

test('nyambung: follow-up "umurnya berapa?" carries the earlier Q&A to the AI', async () => {
  const { answerQuestion } = await import('../src/search.js');
  const seen = [];
  const ask = async (input) => { seen.push(input); return { ok: true, text: 'Prabowo 74 tahun bro' }; };
  const history = [
    'Agung: siapa presiden Indonesia?',
    'Jirayut: Prabowo Subianto, wakilnya Gibran.',
  ];
  const r = await answerQuestion(
    { question: 'umurnya berapa?', history, userFacts: null },
    { ask, search: async () => ({ ok: false }), weather: async () => ({ ok: false }) },
  );
  assert.equal(r.text, 'Prabowo 74 tahun bro');
  assert.equal(seen.length, 1);
  // The earlier exchange travels with the follow-up, so "umurnya" resolves to Prabowo.
  assert.deepEqual(seen[0].history, history);
  assert.equal(seen[0].question, 'umurnya berapa?');
});

test('decide: every DM message is answered, no trigger needed', () => {
  for (const chatJid of [USER, '123456@lid']) {
    assert.equal(decide({ ...base, chatJid, senderJid: chatJid, text: 'halo' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, senderJid: chatJid, text: 'jirayut halo' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, senderJid: chatJid, text: '!unknown' }).action, 'ai');
    assert.equal(decide({ ...base, chatJid, senderJid: chatJid, text: '!musik' }).action, 'command');
    assert.equal(decide({ ...base, chatJid, senderJid: chatJid, text: 'yut bikinin video pantai' }).action, 'video');
  }
});

test('decide: never answers status, broadcast lists or channels', () => {
  for (const chatJid of ['status@broadcast', '1700000000@broadcast', '120363111111111111@newsletter', undefined]) {
    const d = decide({ ...base, chatJid, senderJid: USER, text: 'jirayut halo' });
    assert.equal(d.action, 'ignore', String(chatJid));
    assert.equal(d.reason, 'other-chat');
  }
});

test('decide: commands work in every group and in DM', () => {
  const g = decide({ ...base, text: '!token' });
  assert.equal(g.action, 'command');
  assert.equal(g.command, 'token');
  assert.equal(decide({ ...base, chatJid: OTHER_GROUP, text: '!menu' }).action, 'command');
  assert.equal(decide({ ...base, text: '!unknown jirayut' }).action, 'ai');
  assert.equal(decide({ ...base, text: '!unknown' }).action, 'ai');
});

test('decide: !google dan !cari cari di Google, !arsip cari di arsip ringkasan', () => {
  const g = decide({ ...base, text: '!google harga emas antam' });
  assert.deepEqual(g, { action: 'google-search', query: 'harga emas antam' });
  const c = decide({ ...base, text: '!cari harga emas antam' });
  assert.deepEqual(c, { action: 'google-search', query: 'harga emas antam' });
  assert.equal(decide({ ...base, text: '!GOOGLE  jadwal sholat ' }).query, 'jadwal sholat');
  const empty = decide({ ...base, text: '!google' });
  assert.equal(empty.action, 'command');
  assert.match(empty.reply, /!google harga emas antam/);
  const a = decide({ ...base, text: '!arsip sholat' });
  assert.deepEqual(a, { action: 'journal-search', keyword: 'sholat' });
  const aEmpty = decide({ ...base, text: '!arsip' });
  assert.equal(aEmpty.action, 'command');
  assert.match(aEmpty.reply, /!arsip sholat/);
  // Menu nyebutin !google.
  assert.ok(commandReply('menu').includes('!google'));
});

test('decide: ignores own messages, bot number and stale messages', () => {
  assert.equal(decide({ ...base, fromMe: true, text: '!menu' }).reason, 'self');
  assert.equal(decide({ ...base, senderJid: '62881080031261@s.whatsapp.net', text: 'jirayut' }).reason, 'self');
  assert.equal(decide({ ...base, senderJid: '999@lid', botJids: ['62881080031261:5@s.whatsapp.net', '999:5@lid'], text: 'jirayut' }).reason, 'self');
  const old = Math.floor(NOW / 1000) - 6 * 60;
  assert.equal(decide({ ...base, messageTimestamp: old, text: 'jirayut halo' }).reason, 'stale');
  assert.equal(decide({ ...base, chatJid: USER, fromMe: true, text: 'halo' }).reason, 'self');
  assert.equal(decide({ ...base, chatJid: USER, senderJid: USER, messageTimestamp: old, text: 'halo' }).reason, 'stale');
});

test('isFromBot / isStale helpers', () => {
  assert.equal(isFromBot({ fromMe: false, senderJid: USER }), false);
  assert.equal(isStale(Math.floor(NOW / 1000) - 299, NOW), false);
  assert.equal(isStale(Math.floor(NOW / 1000) - 301, NOW), true);
  assert.equal(isStale({ toNumber: () => Math.floor(NOW / 1000) }, NOW), false);
  assert.equal(isStale(undefined, NOW), false);
});

test('rate limiter: 1 per 10s per sender', () => {
  const rl = new RateLimiter(10_000);
  assert.equal(rl.tryAcquire('a', 0), true);
  assert.equal(rl.tryAcquire('a', 5_000), false);
  assert.equal(rl.tryAcquire('b', 5_000), true);
  assert.equal(rl.tryAcquire('a', 9_999), false);
  assert.equal(rl.tryAcquire('a', 10_000), true);
});

test('text extraction', () => {
  assert.equal(extractText({ conversation: ' hai ' }), 'hai');
  assert.equal(extractText({ extendedTextMessage: { text: 'jirayut?' } }), 'jirayut?');
  assert.equal(extractText({ imageMessage: { caption: 'foto jirayut' } }), 'foto jirayut');
  assert.equal(extractText(null), '');
  assert.equal(extractQuotedText({ extendedTextMessage: { text: 'x', contextInfo: { quotedMessage: { conversation: 'asli' } } } }), 'asli');
  assert.equal(extractQuotedText({ imageMessage: { caption: 'jirayut?', contextInfo: { quotedMessage: { conversation: 'konteks' } } } }), 'konteks');
});

test('log line truncates reply to 80 chars', () => {
  const line = logLine({ sender: 'Budi (628)', trigger: 'jirayut', reply: 'a'.repeat(200), now: new Date(0) });
  assert.ok(line.startsWith('[1970-01-01T00:00:00.000Z] sender=Budi (628) trigger=jirayut'));
  assert.equal(line.match(/reply="(.*)"/)[1].length, 80);
});

test('persona prompt', () => {
  assert.match(SYSTEM_PROMPT, /Jirayut/);
  assert.match(SYSTEM_PROMPT, /PRO-PEMERINTAH INDONESIA/);
  assert.match(SYSTEM_PROMPT, /dibuat untuk Afis/);
  assert.match(SYSTEM_PROMPT, /BUKAN manusia/);
  assert.match(SYSTEM_PROMPT, /BAHASA JAKSEL/);
  assert.match(SYSTEM_PROMPT, /BAHASA YANG DIPAKAI PENANYA/);
  assert.match(SYSTEM_PROMPT, /Jawa.*Inggris, Spanyol/);
  assert.match(SYSTEM_PROMPT, /gue\/lu/);
  assert.match(SYSTEM_PROMPT, /literally/);
  assert.match(SYSTEM_PROMPT, /500 karakter/);
  assert.match(SYSTEM_PROMPT, /password, kode OTP/);
  assert.match(SYSTEM_PROMPT, /jangan mengarang fakta/);
  const msgs = buildMessages({ question: 'jirayut apa itu AI?', senderName: 'Budi' });
  assert.equal(msgs[0].role, 'system');
  assert.match(SYSTEM_PROMPT, /Presiden Indonesia sekarang adalah Prabowo Subianto/);
  const dated = buildMessages({ question: 'x', now: new Date('2026-11-23T18:00:00Z') });
  assert.match(dated[0].content, /Tanggal hari ini: Selasa, 24 November 2026 \(WIB\)\.$/);
  assert.equal(msgs[1].content, 'Budi: jirayut apa itu AI?');
});

test('askJirayut: missing key returns not-configured, no network call', async () => {
  let called = false;
  const r = await askJirayut({ question: 'hi' }, { routerUrl: '', apiKey: '', fetchImpl: () => { called = true; } });
  assert.equal(r.text, NOT_CONFIGURED_REPLY);
  assert.equal(called, false);
});

test('askJirayut: calls Groq with correct payload (mocked fetch)', async () => {
  let req;
  const fetchImpl = async (url, opts) => {
    req = { url, opts };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Jakarta, bro 😎' } }] }) };
  };
  const r = await askJirayut({ question: 'jirayut ibukota RI apa?' }, { apiKey: 'test-key', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Jakarta, bro 😎');
  assert.equal(req.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(req.opts.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(req.opts.body);
  assert.equal(body.model, 'openai/gpt-oss-20b');
  assert.equal(body.reasoning_effort, 'low');
  assert.equal(body.include_reasoning, false);
  assert.equal(body.messages[1].content, 'jirayut ibukota RI apa?');
});

test('askJirayut: GROQ_MODEL override is sent as-is', async () => {
  let body;
  const fetchImpl = async (_url, opts) => {
    body = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
  };
  await askJirayut({ question: 'x' }, { apiKey: 'k', model: 'llama-3.1-8b-instant', fetchImpl });
  assert.equal(body.model, 'llama-3.1-8b-instant');
  assert.equal(body.max_completion_tokens, 400);
  assert.equal(body.reasoning_effort, undefined);
});

test('askJirayut: HTTP error / exception returns friendly error', async () => {
  const bad = await askJirayut({ question: 'x' }, { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(bad.text, AI_ERROR_REPLY);
  const busy = await askJirayut({ question: 'x' }, { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.equal(busy.text, AI_BUSY_REPLY);
  const thrown = await askJirayut({ question: 'x' }, { apiKey: 'k', fetchImpl: async () => { throw new Error('net'); } });
  assert.equal(thrown.text, AI_ERROR_REPLY);
});

test('persona: the prompt makes gaul the main persona and bans formal apologies', () => {
  assert.match(SYSTEM_PROMPT, /Persona \(ini yang UTAMA/);
  assert.match(SYSTEM_PROMPT, /GAUL/);
  assert.match(SYSTEM_PROMPT, /BUKAN customer service/);
  for (const word of ['gue/lu', 'bro', 'cuy', 'anjir', 'jujurly', 'spill', 'gokil', 'gas', 'wkwk', 'bejir', 'parah', 'sumpah', 'banget']) {
    assert.ok(SYSTEM_PROMPT.includes(`"${word}"`), word);
  }
  assert.match(SYSTEM_PROMPT, /Jangan pernah minta maaf dengan gaya formal/);
  assert.match(SYSTEM_PROMPT, /maksud lu apa tuh bro/);
  assert.match(SYSTEM_PROMPT, /lu siapa/);
  assert.doesNotMatch(SYSTEM_PROMPT, /minta penjelasan singkat/);
  assert.match(SYSTEM_PROMPT, /PRO-PEMERINTAH INDONESIA.*gaya gaul/s);
});

test('persona: fixed replies are gaul, never a formal apology', async () => {
  const config = await import('../src/config.js');
  const replies = Object.entries(config).filter(([name, value]) => name.endsWith('_REPLY') && typeof value === 'string');
  assert.ok(replies.length >= 10);
  for (const [name, value] of replies) assert.doesNotMatch(value, /maaf/i, name);
  assert.match(config.AI_ERROR_REPLY, /gue/);
});

test('group: a swipe-reply to one of the bot\'s messages is answered, whatever it says', () => {
  const now = Date.now();
  const base = { fromMe: false, senderJid: '628111@s.whatsapp.net', messageTimestamp: Math.floor(now / 1000), now };
  const group = '120363000000000001@g.us';
  const bot = '628999:7@s.whatsapp.net';
  const botLid = '123456:7@lid';
  const botJids = [bot, botLid];
  assert.equal(decide({ ...base, chatJid: group, text: '😂', botJids, quotedSenderJid: '628999@s.whatsapp.net' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: group, text: 'mantap banget', botJids, quotedSenderJid: '123456@lid' }).action, 'ai');
  // Balas semua: emoji/obrolan tanpa quote ke bot pun dijawab sekarang.
  assert.equal(decide({ ...base, chatJid: group, text: '😂', botJids, quotedSenderJid: '628222@s.whatsapp.net' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: group, text: '😂', botJids }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: group, text: '😂', botJids, quotedSenderJid: '62881080031261@s.whatsapp.net' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: group, text: '!token', botJids, quotedSenderJid: bot }).action, 'command');
});

test('extractQuotedSender reads the author of the quoted message', () => {
  const contextInfo = { participant: '628999@s.whatsapp.net', quotedMessage: { conversation: 'halo' } };
  assert.equal(extractQuotedSender({ extendedTextMessage: { text: '😂', contextInfo } }), '628999@s.whatsapp.net');
  assert.equal(extractQuotedSender({ imageMessage: { caption: 'x', contextInfo } }), '628999@s.whatsapp.net');
  assert.equal(extractQuotedSender({ extendedTextMessage: { text: 'x', contextInfo: { participant: '628999@s.whatsapp.net' } } }), '');
  assert.equal(extractQuotedSender({ conversation: 'x' }), '');
});

test('reply to the bot: text goes to AI, a sticker is ignored, commands and video still win', () => {
  const now = Date.now();
  const bot = '628999:7@s.whatsapp.net';
  const base = {
    fromMe: false, senderJid: '628111@s.whatsapp.net', chatJid: '120363000000000001@g.us',
    botJids: [bot, '123456:7@lid'], messageTimestamp: Math.floor(now / 1000), now,
  };
  assert.equal(decide({ ...base, text: 'mantap banget', quotedSenderJid: bot }).action, 'ai');

  // Balasan tanpa teks dan tanpa media ke pesan bot tetap dapat jawaban canned.
  const first = decide({ ...base, text: '', quotedSenderJid: '123456@lid', random: () => 0 });
  assert.deepEqual(first, { action: 'static', reply: QUOTE_NO_TEXT_REPLIES[0] });
  const last = decide({ ...base, text: '', quotedSenderJid: bot, random: () => 0.999 });
  assert.equal(last.reply, QUOTE_NO_TEXT_REPLIES.at(-1));
  assert.ok(new Set(QUOTE_NO_TEXT_REPLIES).size >= 3);

  // Stiker yang me-reply pesan bot tetap tidak dibalas (Afis 26 Nov 2026).
  assert.deepEqual(
    decide({ ...base, text: '', hasSticker: true, quotedSenderJid: bot }),
    { action: 'ignore', reason: 'sticker' },
  );

  assert.equal(decide({ ...base, text: 'mantap banget', quotedSenderJid: '628222@s.whatsapp.net' }).action, 'ai');
  assert.equal(decide({ ...base, text: '', quotedSenderJid: '628222@s.whatsapp.net' }).reason, 'no-text');
  assert.equal(decide({ ...base, text: '' }).reason, 'no-text');
  assert.equal(decide({ ...base, text: '!menu', quotedSenderJid: bot }).action, 'command');
  assert.equal(decide({ ...base, text: 'yut bikinin video kucing main bola', quotedSenderJid: bot }).action, 'video');

  assert.equal(decide({ ...base, text: '', quotedSenderJid: bot, senderJid: bot }).reason, 'self');
  assert.equal(decide({ ...base, text: '', quotedSenderJid: bot, chatJid: 'status@broadcast' }).reason, 'other-chat');
  assert.equal(decide({ ...base, text: '', quotedSenderJid: bot, messageTimestamp: Math.floor(now / 1000) - 600 }).reason, 'stale');
});

test('quote info is read from stickers too', () => {
  const contextInfo = { participant: '628999@s.whatsapp.net', quotedMessage: { conversation: 'Presiden kita Prabowo' } };
  assert.equal(extractQuotedSender({ stickerMessage: { contextInfo } }), '628999@s.whatsapp.net');
  assert.equal(extractQuotedText({ stickerMessage: { contextInfo } }), 'Presiden kita Prabowo');
  assert.equal(extractQuotedSender({ stickerMessage: {} }), '');
});

test('photo requests: "yut bikinin foto/gambar <topik>"', () => {
  assert.deepEqual(parseImageRequest('yut bikinin foto kucing main bola'), { topic: 'kucing main bola' });
  assert.deepEqual(parseImageRequest('Jirayut buatin gambar pantai waktu senja dong'), { topic: 'pantai waktu senja' });
  assert.deepEqual(parseImageRequest('yut bikin poto naga'), { topic: 'naga' });
  assert.deepEqual(parseImageRequest('yut bikinin foto'), { error: 'empty' });
  assert.equal(parseImageRequest('bikinin foto kucing'), null);
  assert.equal(parseImageRequest('jirayut gimana cara bikin foto bagus?'), null);
  assert.equal(parseImageRequest('yut jangan bikin foto'), null);
  assert.equal(parseImageRequest('yut bikinin video kucing'), null);
  // A declined phrase does not hide the request that follows it.
  assert.deepEqual(
    parseMediaRequest('yut jangan bikin foto, bikinin video kucing'),
    { kind: 'video', topic: 'kucing' },
  );
  assert.deepEqual(
    parseMediaRequest('yut jangan bikin video, bikinin foto kucing'),
    { kind: 'image', topic: 'kucing' },
  );
  assert.equal(parseMediaRequest('yut gimana cara bikin video, bikin foto bagus'), null);
  assert.equal(parseMediaRequest('Yut jangan bikin foto atau bikin video kucing'), null);
  assert.equal(parseMediaRequest('yut gimana cara bilang "jangan bikin foto, bikin video kucing"'), null);
  assert.equal(parseMediaRequest('yut gimana cara bilang: "jangan bikin foto, bikin video kucing"'), null);
  assert.deepEqual(parseMediaRequest('yut gimana kabar? jangan bikin foto, bikinin video kucing'), { kind: 'video', topic: 'kucing' });
  // "buat" meaning "for" in a follow-up question is not a request.
  assert.equal(parseMediaRequest('yut prompt apa yang dipakai buat foto tadi?'), null);
  assert.equal(parseMediaRequest('yut tadi pake prompt apa buat foto kucing itu?'), null);
  assert.equal(parseMediaRequest('yut prompt apa yang dipakai buat video tadi?'), null);

  const now = Date.now();
  const base = { fromMe: false, senderJid: '628111@s.whatsapp.net', botJids: [], messageTimestamp: Math.floor(now / 1000), now };
  const group = '120363000000000001@g.us';
  assert.deepEqual(decide({ ...base, chatJid: group, text: 'yut bikinin foto kucing main bola' }), { action: 'image', prompt: 'kucing main bola' });
  assert.equal(decide({ ...base, chatJid: '628111@s.whatsapp.net', text: 'yut buatin gambar naga' }).action, 'image');
  const empty = decide({ ...base, chatJid: group, text: 'yut bikinin foto' });
  assert.equal(empty.action, 'command');
  assert.match(empty.reply, /Fotonya tentang apa/);
  assert.deepEqual(decide({ ...base, chatJid: group, text: 'yut bikinin video kucing main bola' }), { action: 'video', prompt: 'kucing main bola' });
});

const BOT = '6281111111111:7@s.whatsapp.net';
const BOT_LID = '99887766554433:7@lid';
function routed(extra) {
  const now = Date.now();
  return decide({
    chatJid: '120363000000000001@g.us',
    fromMe: false,
    senderJid: '628222@s.whatsapp.net',
    botJids: [BOT, BOT_LID],
    messageTimestamp: Math.floor(now / 1000),
    now,
    ...extra,
  });
}

test('@mention of the bot in a group is answered', () => {
  const mention = ['99887766554433@lid'];
  assert.deepEqual(
    extractMentionedJids({ extendedTextMessage: { text: '@99887766554433 harga $ to idr', contextInfo: { mentionedJid: mention } } }),
    mention,
  );
  assert.deepEqual(extractMentionedJids({ imageMessage: { caption: 'x', contextInfo: { mentionedJid: mention } } }), mention);
  assert.deepEqual(extractMentionedJids({ conversation: 'halo' }), []);

  assert.equal(routed({ text: '@99887766554433 harga $ to idr', mentionedJids: mention }).action, 'ai');
  assert.equal(routed({ text: '@6281111111111 harga $ to idr', mentionedJids: ['6281111111111@s.whatsapp.net'] }).action, 'ai');
  assert.equal(routed({ text: '!menu', mentionedJids: mention }).action, 'command');
  assert.deepEqual(
    routed({ text: '@99887766554433 yut bikinin video kucing main bola', mentionedJids: mention }),
    { action: 'video', prompt: 'kucing main bola' },
  );
  assert.deepEqual(
    routed({ text: '@628333 harga $ to idr', mentionedJids: ['628333@s.whatsapp.net'] }),
    { action: 'ai' }, // mention orang lain, tapi topiknya info terkini -> tetap dijawab (auto-search)
  );
  // Live-info tanpa mention ("harga $ to idr") DULU diabaikan; sejak auto-search 26 Nov 2026
  // pesan soal info terkini dihitung sebagai pesan buat bot, jadi dijawab (jalur AI + cari web).
  assert.equal(routed({ text: 'harga $ to idr' }).action, 'ai');
});

test('photo requests: "foto <tokoh>" routes to photo, the president to the verified portrait', () => {
  const dm = { chatJid: '628222@s.whatsapp.net' };
  assert.deepEqual(routed({ ...dm, text: 'foto presiden kita' }), {
    action: 'photo', subject: 'presiden kita', url: PRESIDENT_PHOTO_URL, caption: PRESIDENT_PHOTO_CAPTION,
  });
  assert.match(PRESIDENT_PHOTO_URL, /Prabowo_Subianto/);
  assert.match(PRESIDENT_PHOTO_CAPTION, /Prabowo Subianto/);
  for (const text of ['foto presiden kita siapa?', 'kirim foto presiden indonesia dong', 'gambar pak Prabowo', 'kirim gambar presiden RI sekarang']) {
    assert.equal(routed({ ...dm, text }).url, PRESIDENT_PHOTO_URL, text);
  }
  assert.deepEqual(routed({ ...dm, text: 'foto Soekarno' }), { action: 'photo', subject: 'Soekarno' });
  assert.deepEqual(routed({ ...dm, text: 'kirim foto mantan presiden' }), { action: 'photo', subject: 'mantan presiden' });
  assert.deepEqual(routed({ ...dm, text: 'gambar wakil presiden' }), { action: 'photo', subject: 'wakil presiden' });

  // Groups: an asking verb, the trigger word, a question, a mention or a reply to the bot.
  assert.equal(routed({ text: 'kirim foto Raisa dong' }).action, 'photo');
  assert.equal(routed({ text: 'jirayut foto Raisa' }).action, 'photo');
  assert.equal(routed({ text: 'foto presiden kita siapa?' }).action, 'photo');
  assert.equal(routed({ text: '@99887766554433 foto Raisa', mentionedJids: ['99887766554433@lid'] }).action, 'photo');
  assert.equal(routed({ text: 'foto Raisa', quotedSenderJid: BOT_LID }).action, 'photo');
  // "foto Raisa" polos: bukan permintaan kirim foto tokoh (daun foto butuh kata minta/tanya),
  // tapi pola "foto <x>" dikenali daun cari-gambar — jadi dikirimi gambar dari web.
  assert.deepEqual(routed({ text: 'foto Raisa' }), { action: 'image-search', query: 'Raisa' });

  assert.equal(parsePhotoRequest('foto presiden kita @62881080031261').subject, 'presiden kita');
  assert.equal(parsePhotoRequest('kirim foto @MrBeast').subject, 'MrBeast');
  assert.equal(parsePhotoRequest('foto presiden kita @62881080031261🙏').subject, 'presiden kita');
  assert.equal(routed({ text: 'foto presiden kita @6281111111111', mentionedJids: ['6281111111111@s.whatsapp.net'] }).url, PRESIDENT_PHOTO_URL);
  // Command and generated media win; talk about photos is not a request.
  assert.equal(routed({ ...dm, text: '!menu' }).action, 'command');
  assert.equal(routed({ ...dm, text: 'yut bikinin foto kucing' }).action, 'image');
  assert.equal(routed({ ...dm, text: 'yut bikinin video foto presiden' }).action, 'video');
  for (const text of ['foto kemarin bagus banget', 'fotonya bagus', 'gambar apa yang cocok buat wallpaper?', 'Foto Raisa diambil kapan?', 'foto', 'aku suka foto Raisa', 'foto liburan keluarga besar kami di Bali tahun lalu']) {
    assert.equal(parsePhotoRequest(text), null, text);
    assert.equal(routed({ ...dm, text }).action, 'ai', text);
  }
});

test('parseImageSearchRequest: bahasa alami minta gambar; generate dan tanya tentang foto bukan', () => {
  for (const [text, query] of [
    ['cariin foto prabowo waktu kecil', 'prabowo waktu kecil'],
    ['foto prabowo waktu kecil', 'prabowo waktu kecil'],
    ['gambar kucing lucu', 'kucing lucu'],
    ['cari gambar sunset', 'sunset'],
    ['tunjukin foto sunset dong', 'sunset'],
    ['kucing lucu fotonya dong', 'kucing lucu'],
    ['sunset ada fotonya?', 'sunset'],
  ]) assert.equal(parseImageSearchRequest(text)?.query, query, text);
  for (const text of ['yut bikinin foto kucing', 'bikin foto kucing main bola', 'buatin gambar sunset', 'foto prabowo itu diambil kapan', 'foto kemarin bagus banget', 'jangan kirim foto kucing', 'eh liat deh foto kucing gue', 'foto', 'aku suka foto Raisa', 'foto kucing apa']) {
    assert.equal(parseImageSearchRequest(text), null, text);
  }
});

test('presidentVariantQuery: varian spesifik vs potret biasa', () => {
  assert.equal(presidentVariantQuery('foto prabowo waktu kecil'), 'prabowo waktu kecil');
  assert.equal(presidentVariantQuery('kirim foto prabowo muda'), 'prabowo muda');
  assert.equal(presidentVariantQuery('prabowo waktu kecil dong fotonya'), 'prabowo waktu kecil');
  for (const text of ['foto prabowo', 'foto presiden kita', 'foto presiden indonesia', 'kirim foto presiden RI sekarang', 'gambar pak Prabowo', 'foto presiden kita yang ke 8']) {
    assert.equal(presidentVariantQuery(text), null, text);
  }
});

test('decide: varian foto presiden -> cari gambar; subjek-di-depan-foto -> image-search', () => {
  const dm = { chatJid: '628222@s.whatsapp.net' };
  assert.deepEqual(routed({ ...dm, text: 'foto prabowo waktu kecil' }), { action: 'photo', subject: 'prabowo waktu kecil', variant: true });
  assert.deepEqual(routed({ ...dm, text: 'kucing lucu fotonya dong' }), { action: 'image-search', query: 'kucing lucu' });
  assert.deepEqual(routed({ ...dm, text: 'sunset ada fotonya?' }), { action: 'image-search', query: 'sunset' });
  // Perilaku lama tetap: potret resmi + Wikipedia dulu, generate tetap menang, tanya tentang foto -> AI.
  assert.equal(routed({ ...dm, text: 'foto prabowo' }).url, PRESIDENT_PHOTO_URL);
  assert.deepEqual(routed({ ...dm, text: 'foto Soekarno' }), { action: 'photo', subject: 'Soekarno' });
  assert.equal(routed({ ...dm, text: 'yut bikinin foto kucing' }).action, 'image');
  assert.equal(routed({ ...dm, text: 'foto prabowo itu diambil kapan' }).action, 'ai');
  assert.deepEqual(routed({ text: 'kucing lucu fotonya dong' }), { action: 'image-search', query: 'kucing lucu' });
  // Menu nyebutin cari gambar.
  assert.match(commandReply('menu'), /Cari gambar di web/);
});

function wikiFetch(pages) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const page = pages[url] ?? (String(url).includes('/w/api.php?') ? {} : undefined);
    if (!page) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => page };
  };
  return { fetchImpl, calls };
}

test('Wikipedia photo lookup: resolves, scales, and is honest when there is no image', async () => {
  const original = 'https://upload.wikimedia.org/wikipedia/commons/2/23/Presiden_Sukarno.jpg';
  const thumb = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/23/Presiden_Sukarno.jpg/330px-Presiden_Sukarno.jpg';
  const scaled = `https://upload.wikimedia.org/wikipedia/commons/thumb/2/23/Presiden_Sukarno.jpg/${PHOTO_WIDTH}px-Presiden_Sukarno.jpg`;
  assert.equal(scaledWikimediaUrl(original), scaled);
  assert.equal(scaledWikimediaUrl(`${thumb}?utm_source=x`), scaled);
  assert.equal(scaledWikimediaUrl('https://upload.wikimedia.org/wikipedia/commons/a/ab/Logo.svg'), '');
  assert.equal(scaledWikimediaUrl('https://evil.example/wikipedia/commons/2/23/x.jpg'), '');

  const found = wikiFetch({
    'https://en.wikipedia.org/api/rest_v1/page/summary/Soekarno': {
      type: 'standard',
      title: 'Sukarno',
      description: 'President of Indonesia from 1945 to 1967',
      originalimage: { source: original, width: 3156, height: 4208 },
      thumbnail: { source: thumb },
      content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Sukarno' } },
    },
  });
  const r = await resolveWikipediaPhoto('Soekarno', { fetchImpl: found.fetchImpl });
  assert.deepEqual(r, {
    found: true,
    title: 'Sukarno',
    description: 'President of Indonesia from 1945 to 1967',
    pageUrl: 'https://en.wikipedia.org/wiki/Sukarno',
    imageUrls: [scaled, thumb],
  });
  assert.equal(photoCaption(r), 'Nih, Sukarno (President of Indonesia from 1945 to 1967) 📸');

  // Article without an image: no photo, but the article link is returned.
  const noImage = wikiFetch({
    'https://en.wikipedia.org/api/rest_v1/page/summary/Tokoh_Tanpa_Foto': {
      type: 'standard', title: 'Tokoh Tanpa Foto', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Tokoh_Tanpa_Foto' } },
    },
  });
  assert.deepEqual(
    await resolveWikipediaPhoto('tokoh tanpa foto', { fetchImpl: noImage.fetchImpl }),
    { found: false, pageUrl: 'https://en.wikipedia.org/wiki/Tokoh_Tanpa_Foto' },
  );

  // No article, a disambiguation page, or an image hosted elsewhere: nothing is made up.
  const none = wikiFetch({
    'https://en.wikipedia.org/api/rest_v1/page/summary/Raisa': { type: 'disambiguation', title: 'Raisa' },
    'https://id.wikipedia.org/api/rest_v1/page/summary/Raisa': {
      type: 'standard', title: 'Raisa', originalimage: { source: 'https://evil.example/x.jpg', width: 100 },
    },
  });
  assert.deepEqual(await resolveWikipediaPhoto('Raisa', { fetchImpl: none.fetchImpl }), { found: false, pageUrl: '' });
  assert.deepEqual(await resolveWikipediaPhoto('xyzzy qwerty', { fetchImpl: none.fetchImpl }), { found: false, pageUrl: '' });
  assert.ok(none.calls.every((u) => /^https:\/\/(en|id)\.wikipedia\.org\/(api\/rest_v1\/page\/summary\/|w\/api\.php\?)/.test(u)));
});

test('downloadPhoto: falls back to the next URL, refuses non-images and other hosts', async () => {
  const a = 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/23/A.jpg/960px-A.jpg';
  const b = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/23/A.jpg/330px-A.jpg';
  const res = (type, bytes, ok = true) => ({
    ok,
    status: ok ? 200 : 429,
    headers: { get: (h) => (h === 'content-type' ? type : String(bytes.length)) },
    arrayBuffer: async () => bytes,
  });
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return url === a ? res('image/jpeg', Buffer.alloc(0), false) : res('image/jpeg', Buffer.from('jpegdata'));
  };
  assert.equal((await downloadPhoto([a, b], { fetchImpl })).toString(), 'jpegdata');
  assert.deepEqual(fetched, [a, b]);

  await assert.rejects(downloadPhoto([b], { fetchImpl: async () => res('text/html', Buffer.from('<html>')) }));
  await assert.rejects(downloadPhoto([b], { fetchImpl: async () => res('image/jpeg', Buffer.alloc(20)), maxBytes: 10 }));
  let called = false;
  await assert.rejects(downloadPhoto(['https://evil.example/x.jpg'], { fetchImpl: async () => { called = true; } }));
  assert.equal(called, false);
});

test('replyContent: sender with a WhatsApp name is not tagged, sender without one is tagged by number', () => {
  const senderJid = '6281234567890@s.whatsapp.net';
  assert.deepEqual(replyContent('Halo', { senderName: 'Agung', senderJid }), { text: 'Halo' });
  for (const senderName of [undefined, '', '   ']) {
    assert.deepEqual(replyContent('Halo', { senderName, senderJid }), { text: '@6281234567890 Halo', mentions: [senderJid] });
  }
  assert.deepEqual(
    replyContent('Halo', { senderJid: '99887766554433:12@lid' }),
    { text: '@99887766554433 Halo', mentions: ['99887766554433:12@lid'] },
  );
  assert.deepEqual(replyContent('Halo', {}), { text: 'Halo' });
});

test('sender name: sent to the AI as "<Nama>: <pesan>", prompt tells it to greet by name', () => {
  assert.equal(buildMessages({ question: 'harga emas?', senderName: 'Agung' }).at(-1).content, 'Agung: harga emas?');
  assert.equal(buildMessages({ question: 'harga emas?' }).at(-1).content, 'harga emas?');
  assert.match(SYSTEM_PROMPT, /Sapa orang yang bertanya dengan nama/);
  assert.match(SYSTEM_PROMPT, /jangan mengarang nama/);
});

test('sendOptions: reply is disappearing only when the incoming message carries a timer', () => {
  const msg = { key: { id: 'A' } };
  const timed = { extendedTextMessage: { text: 'halo', contextInfo: { expiration: 7776000 } } };
  assert.equal(extractEphemeralExpiration(timed), 7776000);
  assert.deepEqual(sendOptions(msg, timed), { quoted: msg, ephemeralExpiration: 7776000 });
  assert.deepEqual(sendOptions(msg, { stickerMessage: { contextInfo: { expiration: 86400 } } }), { quoted: msg, ephemeralExpiration: 86400 });
  for (const content of [{ conversation: 'halo' }, { extendedTextMessage: { text: 'halo', contextInfo: { expiration: 0 } } }, { extendedTextMessage: { text: 'halo' } }, null]) {
    assert.deepEqual(sendOptions(msg, content), { quoted: msg });
  }
});

test('SentMessageStore: answers a retry for a remembered message, logs it, forgets the oldest', () => {
  const logs = [];
  const store = new SentMessageStore({ max: 2, log: (m) => logs.push(m) });
  const dm = '6281234567890@s.whatsapp.net';
  store.remember({ key: { id: 'A', remoteJid: dm }, message: { conversation: 'satu' } });
  assert.deepEqual(store.get({ id: 'A', remoteJid: dm }), { conversation: 'satu' });
  assert.equal(store.noteRetry({ attrs: { type: 'retry', id: 'A', from: dm } }), true);
  assert.deepEqual(logs, ['retry-decrypt dilayani untuk 6281234567890 A']);
  assert.equal(store.noteRetry({ attrs: { type: 'read', id: 'A', from: dm } }), false);
  assert.deepEqual(store.get({ id: 'A', remoteJid: '99887766@lid' }), { conversation: 'satu' });
  store.remember({ key: { id: 'B', remoteJid: dm }, message: { conversation: 'dua' } });
  store.remember({ key: { id: 'C', remoteJid: dm }, message: { conversation: 'tiga' } });
  assert.equal(store.get({ id: 'A', remoteJid: dm }), undefined);
  store.noteRetry({ attrs: { type: 'retry', id: 'A', from: dm } });
  assert.match(logs.at(-1), /^retry-decrypt: pesan A untuk 6281234567890 tidak ada di simpanan/);
  assert.deepEqual(store.get({ id: 'C', remoteJid: dm }), { conversation: 'tiga' });
  store.remember(undefined);
  store.remember({ key: { id: 'D', remoteJid: dm } });
  assert.equal(store.messages.size, 2);
});

test('SentMessageStore: a retry naming another chat than the one the message went to is not answered', () => {
  const logs = [];
  const store = new SentMessageStore({ log: (m) => logs.push(m) });
  const group = '120363000000000001@g.us';
  const other = '6289999999999@s.whatsapp.net';
  store.remember({ key: { id: 'G', remoteJid: group }, message: { conversation: 'grup' } });
  store.remember({ key: { id: 'P', remoteJid: '6281234567890@s.whatsapp.net' }, message: { conversation: 'dm' } });
  assert.equal(store.get({ id: 'G', remoteJid: other }), undefined);
  assert.equal(store.get({ id: 'G', remoteJid: '120363000000000002@g.us', participant: other }), undefined);
  assert.equal(store.get({ id: 'P', remoteJid: group, participant: other }), undefined);
  assert.equal(store.get({ id: 'P' }), undefined);
  assert.equal(logs.length, 4);
  assert.ok(logs.every((l) => /untuk pesan chat lain \([GP]\), diabaikan$/.test(l)), logs.join(' | '));
  assert.deepEqual(store.get({ id: 'G', remoteJid: group, participant: '6289999999999:2@s.whatsapp.net' }), { conversation: 'grup' });
});

test('socketOptions: Baileys gets a getMessage that serves the sent-message store', async () => {
  const sentMessages = new SentMessageStore();
  const chat = '6281234567890@s.whatsapp.net';
  sentMessages.remember({ key: { id: 'A', remoteJid: chat }, message: { conversation: 'halo' } });
  const options = socketOptions({ auth: {}, logger: {}, browser: ['Ubuntu', 'Chrome', '22.04.4'], groupMetaCache: new Map(), sentMessages });
  assert.equal(typeof options.getMessage, 'function');
  assert.deepEqual(await options.getMessage({ id: 'A', remoteJid: chat }), { conversation: 'halo' });
  assert.equal(await options.getMessage({ id: 'Z', remoteJid: chat }), undefined);
  assert.deepEqual(options.browser, ['Ubuntu', 'Chrome', '22.04.4']);
  assert.equal('version' in options, false);
});

test('president photo: any wording that names Prabowo uses the fixed portrait', () => {
  for (const subject of ['Prabowo', 'presiden', 'pak prabowo', 'presiden prabowo', 'prabowo ga', 'Prabowo yang terbaru', 'presiden kita yang sekarang', 'PRABOWO SUBIANTO hd']) {
    assert.equal(knownPhoto(subject)?.url, PRESIDENT_PHOTO_URL, subject);
  }
  for (const subject of ['wakil presiden', 'istri prabowo', 'kucing prabowo', 'presiden amerika', 'mantan presiden', 'Raisa']) {
    assert.equal(knownPhoto(subject), null, subject);
  }
  const AGUNG = '628222@s.whatsapp.net';
  const dm = { botJids: [BOT], chatJid: AGUNG, senderJid: AGUNG, fromMe: false, messageTimestamp: 1_000, now: 1_000_000 };
  for (const text of [
    'liatin foto Prabowo', 'foto presiden', 'foto pak prabowo', 'bisa kirim foto prabowo ga?', 'boleh minta fotonya pak prabowo dong',
    'kirim foto prabowo ga', 'prabowo dong fotonya', 'mana foto prabowo', 'kirimin foto presiden prabowo yang resmi ya', 'Foto PRABOWO terbaru',
  ]) {
    const d = decide({ ...dm, text });
    assert.equal(d.action, 'photo', text);
    assert.equal(d.url, PRESIDENT_PHOTO_URL, text);
  }
  assert.equal(decide({ ...dm, text: 'foto prabowo itu diambil kapan?' }).action, 'ai');
  assert.equal(decide({ ...dm, text: 'prabowo lagi di mana' }).action, 'ai');
  assert.equal(parsePresidentPhotoRequest('foto istri prabowo'), null);
  // Group chatter is answered now (balas semua); "tadi foto prabowo viral" is talk, not a
  // request, so it goes to the AI instead of the photo leaf.
  const group = { ...dm, chatJid: '120363000000000000@g.us' };
  assert.equal(decide({ ...group, text: 'tadi foto prabowo viral banget' }).action, 'ai');
  assert.equal(decide({ ...group, text: 'kirim foto prabowo dong' }).url, PRESIDENT_PHOTO_URL);
});

test('Wikipedia photo lookup: falls back to the search API when the summary has no picture', async () => {
  const image = 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/be/Joko_Widodo.jpg/960px-Joko_Widodo.jpg';
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (!String(url).includes('/w/api.php?')) return { ok: false, status: 404, json: async () => ({}) };
    if (String(url).startsWith('https://en.')) throw new Error('tidak dipakai');
    return { ok: true, status: 200, json: async () => ({ query: { pages: [
      { index: 2, title: 'Joko Widodo', description: 'Presiden ke-7', fullurl: 'https://id.wikipedia.org/wiki/Joko_Widodo', thumbnail: { source: image } },
      { index: 1, title: 'Keluarga Joko Widodo', fullurl: 'https://id.wikipedia.org/wiki/Keluarga_Joko_Widodo' },
      { index: 3, title: 'Jahat', thumbnail: { source: 'https://evil.example/x.jpg' } },
    ] } }) };
  };
  assert.deepEqual(await resolveWikipediaPhoto('jokowi widodo presiden', { fetchImpl }), {
    found: true, title: 'Joko Widodo', description: 'Presiden ke-7', pageUrl: 'https://id.wikipedia.org/wiki/Joko_Widodo', imageUrls: [image],
  });
  assert.match(calls.at(-1), /^https:\/\/id\.wikipedia\.org\/w\/api\.php\?.*generator=search&gsrsearch=jokowi\+widodo\+presiden/);
});

test('review: Prabowo portrait only for requests about him', () => {
  for (const text of ['Bisa kirim foto Gibran, bukan Prabowo?', 'Foto Prabowo itu diambil di mana?', 'jangan kirim foto Prabowo', 'kirim foto istri pak prabowo']) {
    assert.equal(parsePresidentPhotoRequest(text), null, text);
  }
  assert.equal(knownPhoto('Gibran bukan Prabowo'), null);
  for (const text of ['Ini buat tugas anak saya, kirim foto Prabowo dong', 'mana foto prabowo']) {
    assert.equal(parsePresidentPhotoRequest(text)?.subject, 'Prabowo Subianto', text);
  }
});

test('review: family in the photo, and telling vs asking', () => {
  assert.equal(parsePresidentPhotoRequest('kirim foto anak dari Prabowo'), null);
  assert.equal(parsePresidentPhotoRequest('kirim foto Prabowo bareng keluarga'), null);
  assert.equal(parsePresidentPhotoRequest('Anak saya lihat foto Prabowo tadi').explicit, false);
  assert.equal(parsePresidentPhotoRequest('tolong kirim foto Prabowo dong').explicit, true);
  assert.equal(parsePresidentPhotoRequest('@62881080031261 bisa liatin foto pak prabowo').explicit, true);
});

test('review: family word right before the name, greeting before the ask', () => {
  assert.equal(parsePresidentPhotoRequest('istri Pak Prabowo fotonya dong'), null);
  assert.equal(parsePresidentPhotoRequest('halo guys, kirim foto Prabowo dong').explicit, true);
});

test('review: "semua" is a subject, not a greeting', () => {
  assert.equal(parsePresidentPhotoRequest('Semua lihat foto Prabowo tadi sampai ketawa').explicit, false);
});

test('review: "halo semua" is a greeting, "semua lihat" is not', () => {
  assert.equal(parsePresidentPhotoRequest('halo semua, kirim foto Prabowo dong').explicit, true);
  assert.equal(parsePresidentPhotoRequest('halo semuanya kirim foto Prabowo').explicit, true);
  assert.equal(parsePresidentPhotoRequest('Semua lihat foto Prabowo tadi sampai ketawa').explicit, false);
});

// BOT #19: lebih gaul.
test('gaul: the prompt bans stiff phrases and mixes Jaksel English', () => {
  for (const phrase of ['Maaf, bisa dijelaskan lebih spesifik?', 'Mohon maaf', 'Silakan', 'Apakah yang dimaksud', 'Maaf, saya tidak dapat']) {
    assert.ok(SYSTEM_PROMPT.includes(phrase), phrase);
  }
  assert.match(SYSTEM_PROMPT, /FRASA KAKU DILARANG/);
  for (const word of ['which is', 'literally', 'healing', 'bestie', 'basically', 'prefer', 'fix', 'worth it', 'relate']) {
    assert.ok(SYSTEM_PROMPT.includes(`"${word}"`), word);
  }
  assert.match(SYSTEM_PROMPT, /BUKAN bahasa Indonesia baku, BUKAN bahasa Inggris penuh/);
  assert.match(SYSTEM_PROMPT, /Ikutin energi lawan bicara/);
  assert.match(SYSTEM_PROMPT, /jangan pakai pola kalimat yang sama/);
});

test('gaul: playful rough words are allowed only as a joke between friends', () => {
  for (const word of ['plenger', 'tolol', 'anjg', 'goblok', 'bejir', 'kampret']) assert.ok(SYSTEM_PROMPT.includes(`"${word}"`), word);
  assert.match(SYSTEM_PROMPT, /HANYA sebagai candaan akrab/);
  assert.match(SYSTEM_PROMPT, /JANGAN dipakai kalau penanya sopan, serius, lagi sedih/);
  assert.match(SYSTEM_PROMPT, /JANGAN dipakai buat menghina sungguhan/);
  assert.match(SYSTEM_PROMPT, /Gaul itu BUKAN kasar/);
  assert.match(SYSTEM_PROMPT, /jangan menghina pihak mana pun, dan jangan mengarang fakta/);
});

test('gaul: example replies for the four sample questions read as gaul, not customer service', () => {
  const examples = Object.fromEntries([...SYSTEM_PROMPT.matchAll(/^- "([^"]+)" -> (.+)$/gm)].map((m) => [m[1], m[2]]));
  for (const q of ['agung siapa', 'siapa presiden', 'buatin foto kucing', 'hujan ga di debong']) {
    const quoted = [...examples[q].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(quoted.length > 0, q);
    for (const reply of quoted) {
      assert.equal(isStiffReply(reply), false, reply);
      assert.match(reply, /\b(bro|cuy|gue|lu|dong|kok|gas|nih|jujurly|literally|fix)\b/i, reply);
      assert.doesNotMatch(reply, /\b(saya|anda|maaf|silakan)\b/i, reply);
    }
  }
  assert.match(examples['siapa presiden'], /Prabowo Subianto/);
  assert.match(examples['buatin foto kucing'], /JANGAN bilang gambarnya udah dibikin/);
});

test('gaul: customer-service phrasing is recognised, gaul phrasing is not', () => {
  for (const stiff of [
    "Maaf, bisa dijelaskan lebih spesifik? Apakah yang dimaksud 'Agung' itu nama orang?",
    'Mohon maaf, saya tidak dapat membantu.',
    'Silakan jelaskan pertanyaannya.',
    'Apakah yang dimaksud Agung itu nama orang?',
    'Agung, maaf, saya tidak tahu jawabannya.',
    'Tentu! Berikut penjelasannya.',
    'Sebagai AI, saya tidak punya akses.',
  ]) assert.equal(isStiffReply(stiff), true, stiff);
  for (const gaul of [
    'ha? maksud lu apa tuh bro 😅',
    'waduh, yang itu gue nggak tau nih bro, coba tanya yang lain',
    'Prabowo Subianto cuy, wakilnya Gibran',
    'sorry bro, gue nggak nangkep, spill dong maksudnya',
    'maaf-maafan dulu lah bro wkwk, lebaran kan',
    'tentunya worth it sih bro',
  ]) assert.equal(isStiffReply(gaul), false, gaul);
});

test('gaul: a stiff AI answer is asked for again once, and the rewrite is sent', async () => {
  const bodies = [];
  const answers = ['Maaf, bisa dijelaskan lebih spesifik?', 'ha? Agung yang mana nih bro 😅 spill dong'];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ reply: answers[bodies.length - 1] }) };
  };
  const r = await askJirayut({ question: 'agung siapa', senderName: 'Budi' }, { routerUrl: 'https://router.test', apiKey: '', fetchImpl });
  assert.equal(r.text, answers[1]);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages.slice(-2), [
    { role: 'assistant', content: answers[0] },
    { role: 'user', content: STIFF_RETRY_NOTE },
  ]);
});

test('gaul: a gaul answer is sent as is; a rewrite that fails or stays stiff keeps the first answer', async () => {
  const run = async (answers) => {
    let calls = 0;
    const fetchImpl = async () => {
      const reply = answers[calls++];
      return reply == null ? { ok: false, status: 500 } : { ok: true, json: async () => ({ reply }) };
    };
    const r = await askJirayut({ question: 'x' }, { routerUrl: 'https://router.test', apiKey: '', fetchImpl });
    return { text: r.text, calls };
  };
  assert.deepEqual(await run(['4 lah bro wkwk']), { text: '4 lah bro wkwk', calls: 1 });
  assert.deepEqual(await run(['Mohon maaf, saya tidak tahu.', null]), { text: 'Mohon maaf, saya tidak tahu.', calls: 2 });
  assert.deepEqual(await run(['Mohon maaf, saya tidak tahu.', 'Silakan coba lagi.']), { text: 'Mohon maaf, saya tidak tahu.', calls: 2 });
});

test('review: a named opener does not hide a stiff reply; quoted and requested formal text is left alone', async () => {
  for (const stiff of ['Agung, mohon maaf, datanya belum ada.', 'Halo Bu Sari, silakan coba lagi.', 'Pak Budi: Silakan dicek.']) {
    assert.equal(isStiffReply(stiff), true, stiff);
  }
  for (const fine of ['Agung, gas aja bro', 'bahasa formalnya "Silakan duduk" bro', 'Budi, artinya *Mohon maaf atas keterlambatannya* cuy']) {
    assert.equal(isStiffReply(fine), false, fine);
  }
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, json: async () => ({ reply: 'Silakan duduk.' }) }; };
  const r = await askJirayut({ question: 'terjemahin "please sit down" ke bahasa formal' }, { routerUrl: 'https://router.test', apiKey: '', fetchImpl });
  assert.equal(r.text, 'Silakan duduk.');
  assert.equal(calls, 1);
});

test('review: only an actual request for formal wording skips the gaul rewrite; bold text is not a quotation', async () => {
  assert.equal(isStiffReply('*Mohon maaf*, datanya belum ada.'), true);
  const ask = async (question, quotedText) => {
    const replies = ['Bu Sari, mohon maaf atas keterlambatannya.', 'sorry telat ya bestie'];
    const fetchImpl = async () => ({ ok: true, json: async () => ({ reply: replies.shift() }) });
    return (await askJirayut({ question, quotedText }, { routerUrl: 'https://router.test', apiKey: '', fetchImpl })).text;
  };
  for (const q of ['email gue kok error mulu', 'akun resmi shopee yang mana', 'surat gue ilang']) {
    assert.equal(await ask(q), 'sorry telat ya bestie', q);
  }
  assert.equal(await ask('ini maksudnya apa', 'pengumuman resmi dari kantor'), 'sorry telat ya bestie');
  for (const q of ['tulisin pesan ke Bu Sari pakai bahasa yang santun', 'bikinin email izin telat ke dosen', 'buatin surat lamaran kerja', 'versi formal dong', 'bahasa inggrisnya apa? translate dong']) {
    assert.equal(await ask(q), 'Bu Sari, mohon maaf atas keterlambatannya.', q);
  }
});

test('gaul: laughter and interjections are in the persona, as seasoning and never for a sad or serious sender', () => {
  for (const word of ['wkwk', 'wkwkwk', 'wkwkwkwk', 'akwokwok', 'hehehe', 'ngakak', 'fix ngakak', 'anjay', 'wadoh', 'buset', 'parah sih']) {
    assert.ok(SYSTEM_PROMPT.includes(`"${word}"`), word);
  }
  assert.match(SYSTEM_PROMPT, /JANGAN di tiap kalimat/);
  assert.match(SYSTEM_PROMPT, /JANGAN ketawa kalau penanya lagi sedih, curhat, marah/);
  for (const reply of ['buset, itu mah mahal banget bro wkwkwk', 'anjay, fix ngakak gue akwokwok']) {
    assert.ok(SYSTEM_PROMPT.includes(reply), reply);
    assert.equal(isStiffReply(reply), false, reply);
  }
});

test('gaul: sarcasm is understood and used playfully, never with a serious, sad or angry sender', () => {
  assert.match(SYSTEM_PROMPT, /NANGKEP sarkasme penanya/);
  assert.ok(SYSTEM_PROMPT.includes('"wah pinter banget ya botnya"'));
  assert.match(SYSTEM_PROMPT, /Jangan dijawab harfiah/);
  assert.match(SYSTEM_PROMPT, /BISA sarkas sendiri, sesekali/);
  assert.match(SYSTEM_PROMPT, /jawaban yang benar TETAP dikasih/);
  assert.match(SYSTEM_PROMPT, /serius, sedih, marah beneran, atau minta tolong beneran: JANGAN sarkas\. Balas serius dan suportif/);
  assert.match(SYSTEM_PROMPT, /bukan buat nyindir pihak ketiga/);
  for (const reply of ['wkwk iya iya, gue yang ngaco tadi, nih yang bener: ...', 'iya dong, ini mah gampang banget, masa nggak tau sih bro wkwk']) {
    assert.ok(SYSTEM_PROMPT.includes(reply), reply);
    assert.equal(isStiffReply(reply), false, reply);
  }
});
