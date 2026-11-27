import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { askJirayut, buildCoarenaBody, buildMessages, buildRouterBody, chat } from '../src/ai.js';
import { createBot } from '../src/bot.js';
import { AI_BUSY_REPLY, AI_ROUTER_URL, COARENA_URL, DEFAULT_ROUTER_MODEL, GOOGLE_FAILED_REPLY, GROQ_URL, IMAGE_NOT_FOUND_REPLY, SEARCH_FAILED_REPLY, VISION_ERROR_REPLY, VISION_NOT_CONFIGURED_REPLY, VISION_TOO_BIG_REPLY } from '../src/config.js';
import { RetryCounterCache, SentMessageStore, acquireSessionLock, socketOptions } from '../src/session.js';

const BOT = '62881080031261:5@s.whatsapp.net';
const BOT_LID = '99000111222333:5@lid';
const GROUP = '120363000000000001@g.us';
const AGUNG = '6281234567890@s.whatsapp.net';
const BUDI = '6289999999999@s.whatsapp.net';

function harness(overrides = {}) {
  let clock = 1_800_000_000_000;
  let seq = 0;
  const sent = [];
  const asked = [];
  const logs = [];
  const sock = {
    user: { id: BOT, lid: BOT_LID },
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, content, options) => {
      seq += 1;
      const message = content.text != null ? { extendedTextMessage: { text: content.text } } : { imageMessage: { caption: content.caption } };
      const out = { key: { id: `OUT${seq}`, remoteJid: jid, fromMe: true }, message };
      sent.push({ jid, content, options, out });
      return out;
    },
  };
  const sentMessages = overrides.sentMessages ?? new SentMessageStore({ log: (m) => logs.push(m) });
  const bot = createBot({
    getSock: () => sock,
    sentMessages,
    log: (m) => logs.push(m),
    out: () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    ask: async (input) => { asked.push(input); return { ok: true, text: `jawab: ${input.question}` }; },
    search: async () => ({ ok: false }),
    weather: async () => ({ ok: false }),
    burstWaitMs: 0, // tes lama: agregasi burst mati, pesan diproses langsung (tes burst pakai override sendiri)
    ...overrides,
  });
  let n = 0;
  const incoming = (chatJid, text, { from = AGUNG, name = 'Agung', context, message } = {}) => {
    n += 1;
    return {
      key: { id: `IN${n}`, remoteJid: chatJid, fromMe: false, ...(chatJid.endsWith('@g.us') ? { participant: from } : {}) },
      pushName: name,
      messageTimestamp: Math.floor(clock / 1000),
      message: message ?? (context ? { extendedTextMessage: { text, contextInfo: context } } : { conversation: text }),
    };
  };
  return { bot, sock, sent, asked, logs, sentMessages, incoming, tick: (ms) => { clock += ms; } };
}

test('rewrite: 20 balasan beruntun ke satu nomor, semuanya bisa dikirim ulang saat HP minta (retry), juga setelah restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-sent-'));
  try {
    const file = join(dir, 'sent-messages.json');
    const logs = [];
    const store = new SentMessageStore({ file, log: (m) => logs.push(m) });
    const h = harness({ sentMessages: store });
    for (let i = 1; i <= 25; i += 1) await h.bot.handleMessage(h.incoming(AGUNG, `pesan ke-${i}`));
    await h.bot.idle();
    assert.equal(h.sent.length, 25);

    const getMessage = socketOptions({ auth: {}, browser: ['Ubuntu', 'Chrome', '22.04.4'], groupMetaCache: new Map(), sentMessages: store, retryCounters: new RetryCounterCache() }).getMessage;
    for (const { out } of h.sent) {
      store.noteRetry({ attrs: { type: 'retry', id: out.key.id, from: AGUNG } });
      assert.deepEqual(await getMessage({ id: out.key.id, remoteJid: AGUNG, fromMe: true }), out.message);
    }
    assert.equal(store.served, 25);
    assert.equal(logs.filter((l) => /^retry-decrypt dilayani untuk 6281234567890 OUT\d+$/.test(l)).length, 25);

    store.flush();
    const afterRestart = new SentMessageStore({ file });
    assert.equal(afterRestart.size, 25);
    for (const { out } of h.sent) assert.deepEqual(afterRestart.get({ id: out.key.id, remoteJid: '99887766@lid' }), out.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SentMessageStore: binary content (Buffer) survives the round trip to disk; old entries are dropped on load', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-sent-'));
  try {
    const file = join(dir, 's.json');
    let t = 1000;
    const a = new SentMessageStore({ file, maxAgeMs: 500, now: () => t });
    a.remember({ key: { id: 'OLD', remoteJid: AGUNG }, message: { conversation: 'lama' } });
    t = 1400;
    a.remember({ key: { id: 'IMG', remoteJid: AGUNG }, message: { imageMessage: { mediaKey: Buffer.from([1, 2, 255]) } } });
    a.flush();
    t = 1600;
    const b = new SentMessageStore({ file, maxAgeMs: 500, now: () => t });
    assert.equal(b.get({ id: 'OLD', remoteJid: AGUNG }), undefined);
    t = 2000;
    assert.equal(a.get({ id: 'IMG', remoteJid: AGUNG }), undefined);
    t = 1600;
    const img = b.get({ id: 'IMG', remoteJid: AGUNG });
    assert.ok(Buffer.isBuffer(img.imageMessage.mediaKey));
    assert.deepEqual([...img.imageMessage.mediaKey], [1, 2, 255]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('socketOptions: getMessage, msgRetryCounterCache dan pemulihan sesi otomatis terpasang', () => {
  const retryCounters = new RetryCounterCache();
  const o = socketOptions({ auth: {}, browser: ['Ubuntu', 'Chrome', '22.04.4'], groupMetaCache: new Map(), sentMessages: new SentMessageStore(), retryCounters });
  assert.equal(typeof o.getMessage, 'function');
  assert.equal(o.msgRetryCounterCache, retryCounters);
  assert.equal(o.enableAutoSessionRecreation, true);
  assert.equal(o.enableRecentMessageCache, true);
  assert.equal(o.maxMsgRetryCount, 10);
});

test('RetryCounterCache: counts per message, expires, is bounded', () => {
  let t = 0;
  const c = new RetryCounterCache({ ttlMs: 100, max: 2, now: () => t });
  assert.equal(c.get('a'), undefined);
  c.set('a', 1);
  c.set('a', (c.get('a') ?? 0) + 1);
  assert.equal(c.get('a'), 2);
  c.set('b', 1);
  c.set('c', 1);
  assert.equal(c.get('a'), undefined);
  t = 101;
  assert.equal(c.get('b'), undefined);
  c.set('d', 1);
  c.del('d');
  assert.equal(c.get('d'), undefined);
});

test('acquireSessionLock: a second live process is refused, a dead holder is replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-lock-'));
  try {
    const first = acquireSessionLock(dir, { pid: 111, isAlive: () => true });
    assert.equal(first.ok, true);
    assert.deepEqual(acquireSessionLock(dir, { pid: 222, isAlive: () => true }), { ok: false, pid: 111 });
    assert.equal(acquireSessionLock(dir, { pid: 222, isAlive: () => false }).ok, true);
    first.release();
    assert.deepEqual(acquireSessionLock(dir, { pid: 333, isAlive: () => true }), { ok: false, pid: 222 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('send: a send that fails on a dropped connection is retried once and still stored', async () => {
  const h = harness();
  const real = h.sock.sendMessage;
  let calls = 0;
  h.sock.sendMessage = async (...a) => {
    calls += 1;
    if (calls <= 2) throw new Error('Connection Closed');
    return real(...a);
  };
  await h.bot.handleMessage(h.incoming(AGUNG, 'halo'));
  await h.bot.idle();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sentMessages.size, 1);
});

test('ai: presiden sekarang = Prabowo ada di instruksi yang dikirim ke router, bersama tanggal hari ini', async () => {
  const messages = buildMessages({ question: 'siapa presiden indonesia sekarang?', senderName: 'Agung' });
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /Presiden Indonesia sekarang adalah Prabowo Subianto/);
  assert.match(messages[0].content, /20 Oktober 2024/);
  assert.match(messages[0].content, /Gibran Rakabuming Raka/);
  assert.match(messages[0].content, /Joko Widodo[^\n]*2014-2024[^\n]*bukan presiden sekarang/);
  assert.match(messages[0].content, /Tanggal hari ini:/);

  let req;
  const fetchImpl = async (url, opts) => { req = { url, body: JSON.parse(opts.body), headers: opts.headers }; return { ok: true, json: async () => ({ reply: 'Prabowo Subianto lah bro 😎', model: 'gemini-3-flash' }) }; };
  const r = await askJirayut({ question: 'siapa presiden indonesia sekarang?', senderName: 'Agung' }, { routerUrl: AI_ROUTER_URL, apiKey: '', fetchImpl });
  assert.equal(req.url, `${AI_ROUTER_URL}/chat`);
  assert.equal(req.body.model, DEFAULT_ROUTER_MODEL);
  assert.equal(req.body.model, 'gemini-3-flash');
  assert.equal(req.headers.Authorization, undefined);
  assert.match(req.body.messages[0].content, /Prabowo Subianto/);
  assert.equal(req.body.messages.at(-1).content, 'Agung: siapa presiden indonesia sekarang?');
  assert.deepEqual(r, { ok: true, text: 'Prabowo Subianto lah bro 😎', backend: 'ai-router' });
});

test('ai: router gagal / timeout / jawaban kosong → pindah ke Groq dengan GROQ_API_KEY', async () => {
  for (const routerResponse of [
    async () => ({ ok: false, status: 503 }),
    async () => { throw new Error('The operation was aborted due to timeout'); },
    async () => ({ ok: true, json: async () => ({ error: 'semua model gagal' }) }),
  ]) {
    const urls = [];
    const errors = [];
    const fetchImpl = async (url, opts) => {
      urls.push(url);
      if (url !== GROQ_URL) return routerResponse();
      assert.equal(opts.headers.Authorization, 'Bearer k');
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'dari groq' } }] }) };
    };
    const r = await chat([{ role: 'user', content: 'hi' }], { routerUrl: AI_ROUTER_URL, apiKey: 'k', fetchImpl, onError: (e) => errors.push(e.message) });
    assert.deepEqual(urls, [`${AI_ROUTER_URL}/chat`, GROQ_URL]);
    assert.deepEqual(r, { ok: true, text: 'dari groq', backend: 'groq' });
    assert.match(errors[0], /pindah ke Groq$/);
  }
});

test('ai: router 429 tanpa Groq → balasan "lagi rame"; router mati dan tanpa key → belum dikonfigurasi', async () => {
  const r = await askJirayut({ question: 'hi' }, { routerUrl: AI_ROUTER_URL, apiKey: '', fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.deepEqual(r, { ok: false, text: AI_BUSY_REPLY });
  assert.deepEqual(await chat([], { routerUrl: '', apiKey: '', coarenaApiKey: '' }), { ok: false, configured: false, busy: false });
});

test('ai: Groq gagal / timeout / 429 → pindah ke Coarena dengan COARENA_API_KEY, dan provider yang menjawab dicatat', async () => {
  for (const groqResponse of [
    async () => ({ ok: false, status: 500 }),
    async () => ({ ok: false, status: 429 }),
    async () => { throw new Error('The operation was aborted due to timeout'); },
  ]) {
    const calls = [];
    const errors = [];
    const answered = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers, signal: opts.signal });
      if (url === GROQ_URL) return groqResponse();
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'dari coarena' } }] }) };
    };
    const r = await chat([{ role: 'user', content: 'hi' }], {
      routerUrl: '', apiKey: 'g', coarenaApiKey: 'c', fetchImpl,
      onError: (e) => errors.push(e.message), onAnswer: (b) => answered.push(b),
    });
    assert.deepEqual(calls.map((c) => c.url), [GROQ_URL, COARENA_URL]);
    assert.equal(calls[1].headers.Authorization, 'Bearer c');
    assert.equal(calls[1].body.model, 'gemini-3-8-flash');
    assert.ok(calls[1].body.max_tokens >= 1024);
    assert.deepEqual(calls[1].body.messages, [{ role: 'user', content: 'hi' }]);
    assert.deepEqual(r, { ok: true, text: 'dari coarena', backend: 'coarena' });
    assert.match(errors[0], /pindah ke Coarena$/);
    assert.deepEqual(answered, ['coarena']);
  }
});

test('ai: Groq berhasil → Coarena tidak dipanggil; tanpa COARENA_API_KEY → tetap Groq saja', async () => {
  const urls = [];
  const answered = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true, json: async () => ({ choices: [{ message: { content: 'dari groq' } }] }) }; };
  const r = await chat([{ role: 'user', content: 'hi' }], { routerUrl: '', apiKey: 'g', coarenaApiKey: 'c', fetchImpl, onAnswer: (b) => answered.push(b) });
  assert.deepEqual(urls, [GROQ_URL]);
  assert.deepEqual(r, { ok: true, text: 'dari groq', backend: 'groq' });
  assert.deepEqual(answered, ['groq']);

  const busy = await askJirayut({ question: 'x' }, { routerUrl: '', apiKey: 'g', coarenaApiKey: '', fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.deepEqual(busy, { ok: false, text: AI_BUSY_REPLY });
});

test('ai: body Coarena: max_tokens >= 1024, timeout default >= 60 detik', async () => {
  const body = buildCoarenaBody([{ role: 'user', content: 'x' }]);
  assert.equal(body.model, 'gemini-3-8-flash');
  assert.ok(body.max_tokens >= 1024);
  const { COARENA_TIMEOUT_MS } = await import('../src/config.js');
  assert.ok(COARENA_TIMEOUT_MS >= 60_000);
});

test('ai: pesan non-system dipotong ke 2000 karakter untuk router, system prompt utuh', () => {
  const system = 's'.repeat(5000);
  const body = buildRouterBody([{ role: 'system', content: system }, { role: 'user', content: 'x'.repeat(3000) }, { role: 'user', content: 'pendek' }]);
  assert.equal(body.model, 'gemini-3-flash');
  assert.equal(body.messages[0].content, system);
  assert.ok(body.messages[1].content.length <= 2000);
  assert.equal(body.messages[2].content, 'pendek');
});

test('routing: harga terkini dicari dulu, hasil pencarian jadi konteks AI; gagal cari → jujur, AI tidak dipanggil', async () => {
  const queries = [];
  const context = '- [24 Nov 2026] Harga emas Antam hari ini Rp2.540.000 per gram (Kontan)';
  const h = harness({ search: async (q) => { queries.push(q); return { ok: true, context }; } });
  await h.bot.handleMessage(h.incoming(AGUNG, 'harga emas sekarang berapa?'));
  await h.bot.idle();
  assert.deepEqual(queries, ['harga emas berapa?']);
  assert.equal(h.asked[0].searchContext, context);
  const viaRouter = buildMessages(h.asked[0]);
  assert.doesNotMatch(viaRouter[0].content, /Rp2\.540\.000/);
  assert.match(viaRouter[1].content, /<hasil_pencarian>[\s\S]*Rp2\.540\.000[\s\S]*Kontan/);

  const f = harness({ search: async () => ({ ok: false }) });
  await f.bot.handleMessage(f.incoming(AGUNG, 'harga emas sekarang berapa?'));
  await f.bot.idle();
  assert.equal(f.asked.length, 0);
  assert.equal(f.sent[0].content.text, SEARCH_FAILED_REPLY);
});

test('routing DM: tiap pesan dibalas, beruntun diantre (bukan dibuang), membalas ke pesan yang benar', async () => {
  const h = harness();
  const msgs = ['satu', 'dua', 'tiga'].map((t) => h.incoming(AGUNG, t));
  for (const m of msgs) assert.equal(await h.bot.handleMessage(m), 'ai');
  await h.bot.idle();
  assert.deepEqual(h.sent.map((s) => s.content.text), ['jawab: satu', 'jawab: dua', 'jawab: tiga']);
  assert.deepEqual(h.sent.map((s) => s.options.quoted.key.id), msgs.map((m) => m.key.id));
  assert.ok(h.logs.some((l) => l.startsWith('antre-dm')));
});

test('routing grup (satpam): pertanyaan, "jirayut", @mention, reply ke bot — dan obrolan biasa — dibalas', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'modar')), 'ai');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'besok libur gak?')), 'ai');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'jirayut ceritain dong', { from: BUDI, name: 'Budi' })), 'ai');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '@99000111222333 halo', { from: '6287000000001@s.whatsapp.net', name: 'Cici', context: { mentionedJid: ['99000111222333@lid'] } })), 'ai');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'oalah oke', { from: '6287000000002@s.whatsapp.net', name: 'Dedi', context: { participant: '62881080031261@s.whatsapp.net', quotedMessage: { conversation: 'Emas Antam Rp2,5 juta' } } })), 'ai');
  await h.bot.idle();
  assert.equal(h.sent.length, 5);
  assert.ok(h.sent.every((s) => s.jid === GROUP));
  const dedi = h.asked.find((a) => a.senderName === 'Dedi');
  assert.equal(dedi.quotedText, 'Emas Antam Rp2,5 juta');
});

test('routing: tidak membalas pesan sendiri, status, channel, pesan basi', async () => {
  const h = harness();
  const own = h.incoming(AGUNG, 'halo');
  own.key.fromMe = true;
  const stale = h.incoming(AGUNG, 'halo');
  stale.messageTimestamp -= 600;
  for (const m of [own, stale, h.incoming('status@broadcast', 'jirayut halo'), h.incoming('120363111@newsletter', 'jirayut halo?')]) {
    assert.equal(await h.bot.handleMessage(m), 'ignore');
  }
  await h.bot.idle();
  assert.equal(h.sent.length, 0);
});

test('routing quote: reply stiker ke pesan bot diabaikan (stiker tidak dibalas)', async () => {
  const h = harness();
  const m = h.incoming(GROUP, '', { message: { stickerMessage: { contextInfo: { participant: '62881080031261@s.whatsapp.net', quotedMessage: { conversation: 'x' } } } } });
  assert.equal(await h.bot.handleMessage(m), 'ignore');
  await h.bot.idle();
  assert.equal(h.asked.length, 0);
  assert.equal(h.sent.length, 0);
});

test('routing hitung: "7x8" dijawab kalkulator, AI tidak dipanggil', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '7x8')), 'calc');
  await h.bot.idle();
  assert.equal(h.asked.length, 0);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0].content.text, /7 × 8 = \*56\*/);
});

test('routing foto: "foto presiden kita" mengirim gambar (bukan link) lewat jalur yang sama', async () => {
  const fetched = [];
  const h = harness({ fetchPhoto: async (urls) => { fetched.push(urls); return Buffer.alloc(2048); }, resolvePhoto: async () => { throw new Error('tidak dipakai'); } });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'kirim foto presiden kita dong')), 'photo');
  await h.bot.idle();
  assert.equal(h.sent.length, 1);
  assert.ok(Buffer.isBuffer(h.sent[0].content.image));
  assert.match(h.sent[0].content.caption, /Prabowo/);
  assert.ok(h.logs.includes('foto-tokoh: pesan="kirim foto presiden kita dong" subjek="presiden kita" url-tetap'));
  assert.equal(h.sentMessages.size, 1);
  assert.equal(h.asked.length, 0);
});

test('routing cari-gambar: "kucing lucu fotonya dong" mengirim gambar dari pencarian web', async () => {
  const results = [
    { imageUrl: 'https://cdn.example/kucing1.jpg', pageUrl: 'https://contoh.id/kucing-lucu', title: 'Kucing Lucu' },
    { imageUrl: 'https://cdn.example/kucing2.jpg', pageUrl: 'https://contoh.id/kucing-2', title: 'Kucing Lucu 2' },
  ];
  const h = harness({
    searchImages: async () => ({ ok: true, results, engine: 'DuckDuckGo Images' }),
    fetchWebImage: async (urls) => { if (urls[0].includes('kucing1')) return Buffer.alloc(4096); throw new Error('gagal'); },
  });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'kucing lucu fotonya dong')), 'image-search');
  await h.bot.idle();
  const image = h.sent.find((s) => Buffer.isBuffer(s.content.image));
  assert.ok(image);
  assert.match(image.content.caption, /Kucing Lucu/);
  assert.match(image.content.caption, /contoh\.id\/kucing-lucu/);
  assert.equal(h.asked.length, 0);
});

test('routing cari-gambar: download semua gagal -> fallback teks judul + link, bukan gambar ngarang', async () => {
  const h = harness({
    searchImages: async () => ({ ok: true, results: [{ imageUrl: 'https://cdn.example/kucing1.jpg', pageUrl: 'https://contoh.id/kucing-lucu', title: 'Kucing Lucu' }], engine: 'DuckDuckGo Images' }),
    fetchWebImage: async () => { throw new Error('HTTP 403'); },
  });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'kucing lucu fotonya dong')), 'image-search');
  await h.bot.idle();
  const texts = h.sent.map((s) => s.content.text).filter((t) => typeof t === 'string');
  assert.equal(texts.length, 1);
  assert.match(texts[0], /Kucing Lucu/);
  assert.match(texts[0], /contoh\.id\/kucing-lucu/);
  assert.ok(!h.sent.some((s) => Buffer.isBuffer(s.content.image)));
});

test('routing cari-gambar: tidak ada hasil -> balasan jujur', async () => {
  const h = harness({ searchImages: async () => ({ ok: false }) });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'kucing lucu fotonya dong')), 'image-search');
  await h.bot.idle();
  const texts = h.sent.map((s) => s.content.text).filter((t) => typeof t === 'string');
  assert.equal(texts[0], IMAGE_NOT_FOUND_REPLY);
});

test('routing foto: Wikipedia kosong -> jatuh ke cari gambar web', async () => {
  const calls = [];
  const h = harness({
    resolvePhoto: async (subject) => { calls.push(subject); return { found: false, pageUrl: '' }; },
    searchImages: async () => ({ ok: true, results: [{ imageUrl: 'https://cdn.example/raisa.jpg', pageUrl: 'https://contoh.id/raisa', title: 'Raisa' }], engine: 'DuckDuckGo Images' }),
    fetchWebImage: async () => Buffer.alloc(2048),
  });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'foto Raisa')), 'photo');
  await h.bot.idle();
  assert.deepEqual(calls, ['Raisa']);
  const image = h.sent.find((s) => Buffer.isBuffer(s.content.image));
  assert.ok(image);
  assert.match(image.content.caption, /Raisa/);
});

test('routing foto: "foto prabowo waktu kecil" tidak menyentuh Wikipedia, langsung cari gambar', async () => {
  const queries = [];
  const h = harness({
    resolvePhoto: async () => { throw new Error('Wikipedia tidak boleh dipanggil untuk varian'); },
    searchImages: async (query) => { queries.push(query); return { ok: true, results: [{ imageUrl: 'https://cdn.example/prabowo-kecil.jpg', pageUrl: 'https://contoh.id/prabowo-kecil', title: 'Prabowo Waktu Kecil' }], engine: 'DuckDuckGo Images' }; },
    fetchWebImage: async () => Buffer.alloc(3072),
  });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, 'foto prabowo waktu kecil')), 'photo');
  await h.bot.idle();
  assert.deepEqual(queries, ['prabowo waktu kecil']);
  const image = h.sent.find((s) => Buffer.isBuffer(s.content.image));
  assert.ok(image);
  assert.match(image.content.caption, /Prabowo Waktu Kecil/);
});

test('routing nama: nama WA diteruskan ke AI tanpa tag; tanpa nama → "@nomor" + mention asli', async () => {
  const h = harness();
  await h.bot.handleMessage(h.incoming(GROUP, 'jirayut halo'));
  await h.bot.handleMessage(h.incoming(GROUP, 'jirayut halo', { from: BUDI, name: '' }));
  await h.bot.idle();
  assert.equal(h.asked[0].senderName, 'Agung');
  assert.deepEqual(h.sent[0].content, { text: 'jawab: jirayut halo' });
  assert.deepEqual(h.sent[1].content, { text: '@6289999999999 jawab: jirayut halo', mentions: [BUDI] });
});

test('routing ephemeral: timer pesan masuk dipakai di balasan; tanpa timer dikirim biasa', async () => {
  const h = harness();
  await h.bot.handleMessage(h.incoming(AGUNG, 'halo', { context: { expiration: 7776000 } }));
  await h.bot.handleMessage(h.incoming(BUDI, 'halo', { from: BUDI }));
  await h.bot.idle();
  assert.equal(h.sent[0].options.ephemeralExpiration, 7776000);
  assert.equal('ephemeralExpiration' in h.sent[1].options, false);
});

test('routing command: !menu dibalas langsung tanpa AI', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '!menu')), 'command');
  assert.equal(h.sent.length, 1);
  assert.equal(h.asked.length, 0);
});

test('google: !google dan !cari membalas hasil pencarian, gagal dibalas jujur tanpa AI', async () => {
  const results = [
    { title: 'Harga Emas Antam Harian', url: 'https://emasantam.id/harga-emas-antam-harian/', snippet: 'Emas Antam hari ini Rp 2.540.000.', source: 'emasantam.id' },
    { title: 'Beli Emas Batangan Resmi', url: 'https://logammulia.com/harga-emas-hari-ini', snippet: '', source: 'logammulia.com' },
  ];
  const texts = (h) => h.sent.map((s) => s.content.text).filter((t) => typeof t === 'string');
  const h = harness({ google: async (q) => ({ ok: true, results, engine: 'DuckDuckGo Lite' }) });
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '!google harga emas antam')), 'google-search');
  await h.bot.idle();
  assert.equal(h.sent.length, 2); // reaksi 👍 + balasan teks
  assert.equal(texts(h).length, 1);
  assert.match(texts(h)[0], /Hasil cari "harga emas antam"/);
  assert.match(texts(h)[0], /1\. \*Harga Emas Antam Harian\*\nhttps:\/\/emasantam\.id\/harga-emas-antam-harian\//);
  assert.match(texts(h)[0], /2\. \*Beli Emas Batangan Resmi\*/);
  assert.equal(h.asked.length, 0);

  const h2 = harness({ google: async () => ({ ok: false }) });
  assert.equal(await h2.bot.handleMessage(h2.incoming(GROUP, '!cari harga emas')), 'google-search');
  await h2.bot.idle();
  assert.equal(texts(h2)[0], GOOGLE_FAILED_REPLY);
  assert.equal(h2.asked.length, 0);
});

test('vision: stiker di grup diabaikan (stiker tidak dibalas)', async () => {
  const h = harness();
  const action = await h.bot.handleMessage(h.incoming(GROUP, '', { message: { stickerMessage: {} } }));
  await h.bot.idle();
  assert.equal(action, 'ignore');
  assert.equal(h.sent.length, 0);
  assert.equal(h.asked.length, 0);
});

test('balas semua + nyambung: tiap chat grup tanpa trigger dibalas, jawaban kedua pakai konteks jawaban pertama', async () => {
  const h = harness();
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'siapa presiden Indonesia?')), 'ai');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'umurnya berapa?')), 'ai');
  await h.bot.idle();
  assert.equal(h.sent.length, 2);
  assert.equal(h.asked.length, 2);
  // Tiap balasan meng-quote pesan yang dijawabnya.
  assert.ok(h.sent.every((s) => s.options?.quoted), 'balasan harus meng-quote pesan');
  // Jawaban kedua membawa riwayat tanya-jawab pertama, jadi "umurnya" nyambung ke Prabowo.
  const second = h.asked[1];
  assert.ok((second.history ?? []).some((l) => l.includes('siapa presiden Indonesia?')));
  assert.ok((second.history ?? []).some((l) => l.includes('jawab: siapa presiden Indonesia?')));
  // Candaan pendek tetap dibalas (singkat, lewat AI).
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, 'wkwk')), 'ai');
  await h.bot.idle();
  assert.equal(h.sent.length, 3);
});

test('vision: foto + caption "ini apa" di grup dijawab dari vision', async () => {
  const calls = [];
  const h = harness({
    downloadImage: async () => Buffer.from('fake-image-bytes'),
    vision: async (input) => { calls.push(input); return { ok: true, text: 'itu kucing lagi tidur bro' }; },
  });
  const action = await h.bot.handleMessage(h.incoming(GROUP, '', { message: { imageMessage: { caption: 'ini apa', mimetype: 'image/jpeg' } } }));
  await h.bot.idle();
  assert.equal(action, 'vision');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'ask');
  assert.equal(calls[0].question, 'ini apa');
  assert.equal(calls[0].mimetype, 'image/jpeg');
  // Reaksi 👍 dikirim dulu saat foto diproses, lalu balasan teksnya.
  assert.ok(h.sent.some((s) => s.content.react?.text === '👍'));
  assert.equal(h.sent.find((s) => s.content.text)?.content.text, 'itu kucing lagi tidur bro');
  assert.equal(h.asked.length, 0);
});

test('vision: foto + caption "rate dong" dijawab mode rate', async () => {
  const calls = [];
  const h = harness({
    downloadImage: async () => Buffer.from('fake-image-bytes'),
    vision: async (input) => { calls.push(input); return { ok: true, text: '8/10, cakep bro' }; },
  });
  await h.bot.handleMessage(h.incoming(GROUP, '', { message: { imageMessage: { caption: 'rate dong', mimetype: 'image/jpeg' } } }));
  await h.bot.idle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'rate');
  assert.equal(h.sent.find((s) => s.content.text)?.content.text, '8/10, cakep bro');
});

test('vision: foto tanpa caption di DM dideskripsikan, di grup diabaikan', async () => {
  const calls = [];
  const h = harness({
    downloadImage: async () => Buffer.from('fake-image-bytes'),
    vision: async (input) => { calls.push(input); return { ok: true, text: 'foto pantai waktu senja' }; },
  });
  assert.equal(await h.bot.handleMessage(h.incoming(AGUNG, '', { message: { imageMessage: { mimetype: 'image/jpeg' } } })), 'vision');
  assert.equal(await h.bot.handleMessage(h.incoming(GROUP, '', { message: { imageMessage: { mimetype: 'image/jpeg' } } })), 'ignore');
  await h.bot.idle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].question, '');
  assert.equal(h.sent.filter((s) => s.content.text).length, 1);
});

test('vision: foto lebih dari 8MB ditolak tanpa memanggil vision', async () => {
  const calls = [];
  const h = harness({
    downloadImage: async () => Buffer.alloc(9 * 1024 * 1024),
    vision: async (input) => { calls.push(input); return { ok: true, text: 'tidak terpanggil' }; },
  });
  await h.bot.handleMessage(h.incoming(AGUNG, '', { message: { imageMessage: { caption: 'ini apa', mimetype: 'image/jpeg' } } }));
  await h.bot.idle();
  assert.equal(calls.length, 0);
  assert.equal(h.sent.find((s) => s.content.text)?.content.text, VISION_TOO_BIG_REPLY);
});

test('vision: gagal baca foto dibalas jujur, bukan ngarang', async () => {
  const h = harness({
    downloadImage: async () => Buffer.from('fake-image-bytes'),
    vision: async () => ({ ok: false, configured: true }),
  });
  await h.bot.handleMessage(h.incoming(AGUNG, '', { message: { imageMessage: { caption: 'ini apa', mimetype: 'image/jpeg' } } }));
  await h.bot.idle();
  assert.equal(h.sent.find((s) => s.content.text)?.content.text, VISION_ERROR_REPLY);
});

test('vision: kunci belum disetel dibalas jujur, bukan error umum', async () => {
  const h = harness({
    downloadImage: async () => Buffer.from('fake-image-bytes'),
    vision: async () => ({ ok: false, configured: false }),
  });
  await h.bot.handleMessage(h.incoming(AGUNG, '', { message: { imageMessage: { caption: 'ini apa', mimetype: 'image/jpeg' } } }));
  await h.bot.idle();
  assert.equal(h.sent.find((s) => s.content.text)?.content.text, VISION_NOT_CONFIGURED_REPLY);
});
