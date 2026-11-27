import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { RateLimiter, commandReply, decide, parseVideoRequest } from '../src/logic.js';
import { JobQueue, PacedQueue, createReplyGate } from '../src/queue.js';
import { toImagePrompt } from '../src/ai.js';
import {
  IntervalGate,
  VideoError,
  buildFfmpegArgs,
  buildImageUrl,
  fetchImage,
  makeVideo,
  retryAfterMs,
  runFfmpeg,
  videoCaption,
} from '../src/video.js';
import { VIDEO_ASK_TOPIC_REPLY, VIDEO_TOO_LONG_REPLY } from '../src/config.js';

const GROUP = '120363000000000000@g.us';
const USER = '6281234567890@s.whatsapp.net';
const NOW = 1_800_000_000_000;
const base = {
  chatJid: GROUP, fromMe: false, senderJid: USER, botJids: [],
  messageTimestamp: Math.floor(NOW / 1000) - 5, now: NOW,
};

test('parseVideoRequest: topic from natural sentences', () => {
  const cases = {
    'yut bikinin video pemerintah': 'pemerintah',
    'jirayut buatin video kucing main bola': 'kucing main bola',
    'Yut, bikin video pantai sunset dong': 'pantai sunset',
    'JIRAYUT BUATKAN VIDEO Monas malam hari': 'Monas malam hari',
    'tolong yut bikinkan video tentang presiden pidato ya': 'presiden pidato',
    'buat video mobil balap yut': 'mobil balap',
    'yut bikinin gue video naga terbang!!': 'naga terbang',
    'yut bikinin videonya soal  ibu kota  nusantara  pls': 'ibu kota nusantara',
    'halo jirayut, bisa bikinin video kereta cepat whoosh?': 'kereta cepat whoosh',
    'yut buat video 🐱 lucu': '🐱 lucu',
    'Yut, bikin video tentang Jirayut': 'Jirayut',
    'Yut, bikin video Jirayut melawan naga': 'Jirayut melawan naga',
    'bikinin video kucing ya yut': 'kucing',
    'jirayut bisa buatin video robot? 🙏': 'robot? 🙏',
    'Jirayut, bikin video tentang C#': 'C#',
    'Jirayut, bikin video tentang C#?': 'C#',
    'yut bikin video belajar C++ dong': 'belajar C++',
    'Yut, untuk tutorial besok, bikin video tentang kucing': 'kucing',
    'Jirayut, tolong sekali lagi bikin video tentang kucing': 'kucing',
    'yut udah jadi videonya. bikin video naga juga dong': 'naga juga',
    'yut, caranya gampang kok. bikin video kucing ya': 'kucing',
    'Jirayut, udah 👍\nBikin video kucing juga ya': 'kucing juga',
    'Jirayut, tolong sekali *lagi* bikin video kucing': 'kucing',
    'Yut, udah (makasih). Bikin video kucing juga ya': 'kucing juga',
    'Jirayut, udah\n\nBikin video kucing juga ya': 'kucing juga',
    'Jirayut, udah\n  \nBikin video kucing juga ya': 'kucing juga',
    'Yut, untuk tutorial (besok), bikin video kucing': 'kucing',
    'Jirayut, tolong _sekali lagi_ bikin video kucing': 'kucing',
    'yut tips kamu oke. bikin video kucing': 'kucing',
  };
  for (const [text, topic] of Object.entries(cases)) assert.deepEqual(parseVideoRequest(text), { topic }, text);
});

test('parseVideoRequest: no topic, too long, not a request', () => {
  for (const t of ['yut bikinin video', 'jirayut buatin video dong', 'jirayut bikin video dong ya', 'yut bikinin video?', 'bikin video yut', 'Yut bikin video ya yut', 'yut bikin video yut'])
    assert.deepEqual(parseVideoRequest(t), { error: 'empty' }, t);
  assert.deepEqual(parseVideoRequest('yut bikin video ' + 'a'.repeat(200)), { topic: 'a'.repeat(200) });
  assert.deepEqual(parseVideoRequest('yut bikin video ' + 'a'.repeat(201)), { error: 'too-long' });
  assert.deepEqual(parseVideoRequest('yut bikin video ' + '🐱'.repeat(200)), { topic: '🐱'.repeat(200) });
  for (const t of [
    'bikinin video kucing',          // no yut/jirayut
    'yut apa kabar',                 // no video phrase
    'yutub bikinin video kucing',    // "yut" must be a whole word
    'jirayut lihat video kucing',    // not a make-video phrase
    'yut bikinin videoklip kucing',  // "video" must be a whole word
    '!video kucing',
    'Jirayut, gimana cara bikin video di CapCut?',  // how-to question -> AI
    'yut tips bikin video viral apa?',
    'yut jangan bikin video aneh-aneh',            // negated
    'jirayut udah bikin video kemarin',
    'siapa yang bikin video ini yut?',
    'yut gimana sih caranya biar bisa bikin video viral?',
    'jirayut lagi bikin video kucing nih',         // ongoing activity
    'yut, jangan, bikin video',                    // still negated
    'Jirayut, jangan , bikin video kucing',
    'yut eh…jangan bikin video kucing',
    'Jirayut, gimana cara cepat bikin video di CapCut?',
    'yut bagaimana sih langkah-langkah buat video tiktok',
    'yut tutorial dong biar bisa bikin video keren',
    'Jirayut, hasilnya bagus sekali. Lagi bikin video kucing?',
    'Jirayut, gimana caranya (ya?) bikin video di CapCut?',
    'yut *jangan* bikin video kucing',
    'Yut, gimana caranya\nbikin video di CapCut?',
    'yut jangan\nbikin video kucing',
    'Jirayut, gimana caranya\n\nbikin video di CapCut?',
    'Jirayut, jangan\n\nbikin video kucing',

    null,
  ]) assert.equal(parseVideoRequest(t), null, String(t));
});

test('parseVideoRequest: huge message is rejected fast', () => {
  const t0 = performance.now();
  assert.deepEqual(parseVideoRequest('yut bikin video ' + ' ,'.repeat(30_000) + 'x'), { error: 'too-long' });
  assert.deepEqual(parseVideoRequest('yut bikin video ' + 'ya '.repeat(30_000)), { error: 'too-long' });
  assert.ok(performance.now() - t0 < 200);
});

test('decide: video request routing (before AI trigger)', () => {
  assert.deepEqual(decide({ ...base, text: 'yut bikinin video pemerintah' }), { action: 'video', prompt: 'pemerintah' });
  assert.deepEqual(decide({ ...base, text: 'jirayut buatin video kucing main bola' }), { action: 'video', prompt: 'kucing main bola' });
  assert.equal(decide({ ...base, chatJid: USER, text: 'yut bikinin video kucing' }).action, 'video');
  assert.equal(decide({ ...base, chatJid: '1@g.us', text: 'yut bikinin video kucing' }).action, 'video');
  assert.equal(decide({ ...base, chatJid: 'status@broadcast', text: 'yut bikinin video kucing' }).action, 'ignore');
  assert.equal(decide({ ...base, fromMe: true, text: 'jirayut bikinin video kucing' }).action, 'ignore');
  const empty = decide({ ...base, text: 'yut bikinin video' });
  assert.equal(empty.action, 'command');
  assert.equal(empty.reply, VIDEO_ASK_TOPIC_REPLY);
  assert.match(VIDEO_ASK_TOPIC_REPLY, /^Videonya tentang apa\?/);
  assert.equal(decide({ ...base, text: 'yut bikin video ' + 'x'.repeat(201) }).reply, VIDEO_TOO_LONG_REPLY);
});

test('!video command no longer exists; existing behaviour unchanged', () => {
  // '!video kucing' bukan perintah: di grup dijawab AI (balas semua), di DM juga.
  assert.equal(decide({ ...base, text: '!video kucing' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: USER, text: '!video kucing' }).action, 'ai');
  assert.equal(decide({ ...base, text: 'jirayut halo' }).action, 'ai');
  assert.equal(decide({ ...base, text: 'jirayut lihat video kucing' }).action, 'ai');
  assert.equal(decide({ ...base, text: 'Jirayut, gimana cara bikin video di CapCut?' }).action, 'ai');
  assert.equal(decide({ ...base, text: 'yut halo' }).action, 'ai');
  assert.equal(decide({ ...base, text: '!token' }).command, 'token');
  assert.equal(decide({ ...base, text: 'halo semua' }).action, 'ai');
});

test('menu shows how to ask for a video, not !video', () => {
  const menu = commandReply('menu');
  assert.ok(menu.includes('yut bikinin video <topik>'));
  assert.ok(!menu.includes('!video'));
  assert.equal(commandReply('help'), menu);
});

test('video rate limit: 1 per user per 10 minutes, release on failure', () => {
  const rl = new RateLimiter(10 * 60 * 1000);
  assert.equal(rl.remainingMs('a', 0), 0);
  assert.equal(rl.tryAcquire('a', 0), true);
  assert.equal(rl.remainingMs('a', 60_000), 9 * 60 * 1000);
  assert.equal(rl.tryAcquire('a', 9 * 60 * 1000), false);
  assert.equal(rl.tryAcquire('b', 1000), true);
  assert.equal(rl.tryAcquire('a', 10 * 60 * 1000), true);
  rl.release('a');
  assert.equal(rl.tryAcquire('a', 10 * 60 * 1000 + 1), true);
});

test('JobQueue runs one job at a time in FIFO order', async () => {
  const q = new JobQueue();
  const events = [];
  let active = 0;
  let maxActive = 0;
  const job = (name, ms) => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    events.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, ms));
    events.push(`end ${name}`);
    active -= 1;
    return name;
  };
  const a = q.enqueue(job('a', 20));
  const b = q.enqueue(job('b', 5));
  const c = q.enqueue(job('c', 1));
  assert.deepEqual([a.position, b.position, c.position], [0, 1, 2]);
  assert.equal(q.size, 3);
  const results = await Promise.all([a.done, b.done, c.done]);
  assert.deepEqual(results.map((r) => r.value), ['a', 'b', 'c']);
  assert.equal(maxActive, 1);
  assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  assert.equal(q.size, 0);
});

test('JobQueue: failing job does not block the next, and maxPending is enforced', async () => {
  const q = new JobQueue({ maxPending: 1 });
  const bad = q.enqueue(async () => { throw new Error('boom'); });
  const good = q.enqueue(async () => 'ok');
  const full = q.enqueue(async () => 'nope');
  assert.equal(full.accepted, false);
  assert.equal((await bad.done).ok, false);
  assert.deepEqual(await good.done, { ok: true, value: 'ok' });
  assert.equal(q.enqueue(async () => 1).accepted, true);
});

const imageResponse = (body = Buffer.from([0xff, 0xd8, 0xff])) => ({
  ok: true,
  headers: { get: () => 'image/jpeg' },
  arrayBuffer: async () => body,
});

test('buildImageUrl encodes prompt and requests 720x1280', () => {
  const url = new URL(buildImageUrl('kucing & anjing?', 42));
  assert.equal(url.origin + url.pathname, 'https://image.pollinations.ai/prompt/kucing%20%26%20anjing%3F');
  assert.equal(url.searchParams.get('width'), '720');
  assert.equal(url.searchParams.get('height'), '1280');
  assert.equal(url.searchParams.get('seed'), '42');
  assert.equal(url.searchParams.get('nologo'), 'true');
});

const noGate = { wait: async () => {} };
const noSleep = async () => {};

test('fetchImage: retries then throws VideoError(image)', async () => {
  let calls = 0;
  const failing = async () => { calls += 1; return { ok: false, status: 502 }; };
  await assert.rejects(
    fetchImage('x', { fetchImpl: failing, gate: noGate, sleepImpl: noSleep, token: '' }),
    (err) => err instanceof VideoError && err.stage === 'image',
  );
  assert.equal(calls, 3);

  const html = async () => ({ ok: true, headers: { get: () => 'text/html' }, arrayBuffer: async () => Buffer.from('x') });
  await assert.rejects(fetchImage('x', { fetchImpl: html, retries: 0, gate: noGate, token: '' }), /bukan gambar/);

  let n = 0;
  const flaky = async () => { n += 1; if (n === 1) throw new Error('net'); return imageResponse(); };
  assert.equal((await fetchImage('x', { fetchImpl: flaky, gate: noGate, token: '' })).length, 3);
});

test('fetchImage: free-limit 402 waits for Retry-after then succeeds', async () => {
  const slept = [];
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    if (n === 1) return { ok: false, status: 402, text: async () => '{"message":"Free limit reached: 1 image every 45 seconds per IP. Retry after 5s"}' };
    return imageResponse();
  };
  const buf = await fetchImage('x', { fetchImpl, gate: noGate, sleepImpl: async (ms) => { slept.push(ms); }, token: '' });
  assert.equal(buf.length, 3);
  assert.deepEqual(slept, [5000]);
  assert.equal(retryAfterMs('nothing here'), 10_000);
});

test('fetchImage: sends POLLINATIONS_TOKEN as bearer and skips the gate', async () => {
  let headers;
  const gate = { wait: async () => { throw new Error('gate should be skipped'); } };
  await fetchImage('x', { fetchImpl: async (_u, opts) => { headers = opts.headers; return imageResponse(); }, gate, token: 'pk' });
  assert.equal(headers.Authorization, 'Bearer pk');
});

test('IntervalGate spaces calls by minIntervalMs', async () => {
  let t = 1000;
  const slept = [];
  const gate = new IntervalGate(45_000, { now: () => t, sleepImpl: async (ms) => { slept.push(ms); t += ms; } });
  await gate.wait();
  t += 10_000;
  await gate.wait();
  t += 50_000;
  await gate.wait();
  assert.deepEqual(slept, [35_000]);
});

test('toImagePrompt: uses Groq when configured, falls back to original text', async () => {
  const ok = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '"an orange cat playing football"' } }] }) });
  assert.equal(await toImagePrompt('kucing oren main bola', { apiKey: 'k', fetchImpl: ok }), 'an orange cat playing football');
  assert.equal(await toImagePrompt('kucing', { apiKey: '', fetchImpl: ok }), 'kucing');
  assert.equal(await toImagePrompt('kucing', { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 500 }) }), 'kucing');
  assert.equal(await toImagePrompt('kucing', { apiKey: 'k', fetchImpl: async () => { throw new Error('net'); } }), 'kucing');
});

test('buildFfmpegArgs: 10s, 720x1280, 30fps, H.264, no audio, Ken Burns', () => {
  const args = buildFfmpegArgs('/in.jpg', '/out.mp4');
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at('-i'), '/in.jpg');
  assert.equal(at('-t'), '10');
  assert.equal(at('-r'), '30');
  assert.equal(at('-c:v'), 'libx264');
  assert.equal(at('-pix_fmt'), 'yuv420p');
  assert.ok(args.includes('-an'));
  assert.match(at('-vf'), /zoompan=.*:d=300:s=720x1280:fps=30/);
  assert.equal(args.at(-1), '/out.mp4');
});

function fakeSpawn(code, onArgs = () => {}) {
  return (cmd, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => {};
    onArgs(cmd, args);
    setImmediate(() => {
      if (code !== 0) proc.stderr.emit('data', 'bad input');
      proc.emit('close', code, null);
    });
    return proc;
  };
}

test('runFfmpeg resolves on exit 0 and rejects with stderr otherwise', async () => {
  let seen;
  await runFfmpeg(['-version'], { spawnImpl: fakeSpawn(0, (cmd, args) => { seen = [cmd, args]; }) });
  assert.deepEqual(seen, ['ffmpeg', ['-version']]);
  await assert.rejects(runFfmpeg([], { spawnImpl: fakeSpawn(1) }), (err) => err.stage === 'render' && /bad input/.test(err.message));
});

test('makeVideo: mocked fetch + ffmpeg, then cleanup removes temp files', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'jirayut-test-'));
  try {
    const runFfmpegImpl = async (args) => {
      assert.ok(existsSync(args[args.indexOf('-i') + 1]));
      await writeFile(args.at(-1), Buffer.alloc(1234));
    };
    const video = await makeVideo('kucing main bola', { fetchImpl: async () => imageResponse(), gate: noGate, runFfmpegImpl, workDir });
    assert.equal(video.size, 1234);
    assert.ok(existsSync(video.path));
    await video.cleanup();
    assert.equal(existsSync(dirname(video.path)), false);
    assert.deepEqual(await readdir(workDir), []);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('makeVideo: Pollinations / ffmpeg failure throws VideoError and leaves no temp files', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'jirayut-test-'));
  try {
    await assert.rejects(
      makeVideo('x', { fetchImpl: async () => { throw new Error('down'); }, gate: noGate, workDir }),
      (err) => err.stage === 'image',
    );
    await assert.rejects(
      makeVideo('x', { fetchImpl: async () => imageResponse(), gate: noGate, runFfmpegImpl: async () => { throw new VideoError('render', 'x'); }, workDir }),
      (err) => err.stage === 'render',
    );
    await assert.rejects(
      makeVideo('x', { fetchImpl: async () => imageResponse(), gate: noGate, runFfmpegImpl: async () => {}, workDir }),
      /tidak terbentuk/,
    );
    assert.deepEqual(await readdir(workDir), []);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('videoCaption is short', () => {
  assert.equal(videoCaption('kucing'), '🎬 kucing\n— dibikin Jirayut');
  assert.ok(videoCaption('a'.repeat(200)).length < 100);
});

function fakeClock() {
  const clock = { t: 0, sleeps: [] };
  clock.now = () => clock.t;
  clock.sleep = async (ms) => { clock.sleeps.push(ms); clock.t += ms; };
  return clock;
}
const settle = async () => { for (let i = 0; i < 300; i++) await Promise.resolve(); };

function gateHarness() {
  const clock = fakeClock();
  const logs = [];
  const replies = [];
  const opts = { maxWaitMs: 60_000, now: clock.now, sleep: clock.sleep };
  const gate = createReplyGate({
    groupQueue: new PacedQueue({ windowMs: 2_000, ...opts }),
    dmQueue: new PacedQueue({ windowMs: 2_000, ...opts }),
    log: (line) => logs.push(line),
  });
  const send = (inGroup, text, senderJid = 'a@s.whatsapp.net') => gate({ inGroup, senderJid, sender: 'Afis' }, async () => { replies.push(text); });
  return { clock, logs, replies, send };
}

test('DM: two messages within the cooldown both get a reply, in order, the second one delayed', async () => {
  const { clock, logs, replies, send } = gateHarness();
  assert.equal(send(false, 'lo ganti bahasa spayol'), true);
  await settle();
  clock.t += 500;
  assert.equal(send(false, 'oalah wkw'), true);
  await settle();
  assert.deepEqual(replies, ['lo ganti bahasa spayol', 'oalah wkw']);
  assert.deepEqual(clock.sleeps, [1_500]);
  assert.equal(logs.filter((l) => l.startsWith('antre-dm')).length, 1);
});

test('PacedQueue: a burst runs in order and a failed job does not block the next one', async () => {
  const clock = fakeClock();
  const q = new PacedQueue({ windowMs: 2_000, now: clock.now, sleep: clock.sleep });
  const done = [];
  const failed = q.run('a', async () => { throw new Error('boom'); });
  const rest = [1, 2, 3].map((n) => q.run('a', async () => { done.push(n); }));
  const other = q.run('b', async () => { done.push('b'); });
  await assert.rejects(failed, /boom/);
  await Promise.all([...rest, other]);
  assert.deepEqual(done.filter((x) => x !== 'b'), [1, 2, 3]);
  assert.ok(done.includes('b'));
  assert.equal(q.waitMs('a'), 2_000);
  clock.t += 2_000;
  await settle();
  assert.equal(q.waitMs('a'), 0);
  assert.equal(q.waitMs('b'), 0);
});

test('group: two questions from one sender within 2 seconds are both answered, the second one delayed', async () => {
  const { clock, logs, replies, send } = gateHarness();
  assert.equal(send(true, 'harga dolar berapa?'), true);
  await settle();
  clock.t += 500;
  assert.equal(send(true, 'kalau euro berapa?'), true);
  await settle();
  assert.deepEqual(replies, ['harga dolar berapa?', 'kalau euro berapa?']);
  assert.deepEqual(clock.sleeps, [1_500]);
  assert.equal(logs.filter((l) => l.startsWith('antre-grup')).length, 1);
  assert.equal(logs.filter((l) => l.startsWith('rate-limit')).length, 0);
});

test('group: a third message in a burst is still answered, not dropped', async () => {
  const { logs, replies, send } = gateHarness();
  for (const text of ['satu?', 'dua?', 'tiga?']) assert.equal(send(true, text), true);
  await settle();
  await settle();
  assert.deepEqual(replies, ['satu?', 'dua?', 'tiga?']);
  assert.equal(logs.filter((l) => l.startsWith('rate-limit')).length, 0);
});

test('group: questions from different senders at the same time are both answered without waiting', async () => {
  const { clock, logs, replies, send } = gateHarness();
  assert.equal(send(true, 'siapa presiden kita?', 'a@s.whatsapp.net'), true);
  assert.equal(send(true, 'jam berapa sekarang?', 'b@s.whatsapp.net'), true);
  await settle();
  assert.deepEqual(replies.sort(), ['jam berapa sekarang?', 'siapa presiden kita?']);
  assert.deepEqual(clock.sleeps, []);
  assert.deepEqual(logs, []);
});

test('group: ordinary statements are answered now, stickers stay ignored (balas semua)', () => {
  const base = { chatJid: '120363000000000000@g.us', fromMe: false, senderJid: 'a@s.whatsapp.net', botJids: ['62881@s.whatsapp.net'] };
  assert.equal(decide({ ...base, text: 'modar' }).action, 'ai');
  assert.deepEqual(decide({ ...base, text: '' }), { action: 'ignore', reason: 'no-text' });
  assert.deepEqual(decide({ ...base, text: '', hasSticker: true }), { action: 'ignore', reason: 'sticker' });
});

test('queue: a message is dropped and logged only when it would wait more than 60 seconds', async () => {
  const { logs, replies, send } = gateHarness();
  const accepted = Array.from({ length: 34 }, (_, n) => send(true, `tanya ${n}?`));
  assert.deepEqual(accepted, [...Array(31).fill(true), false, false, false]);
  await settle();
  await settle();
  assert.equal(replies.length, 31);
  assert.equal(logs.filter((l) => l.startsWith('rate-limit')).length, 3);
  assert.equal(send(true, 'tanya lagi?'), true);
});

test('the bot never replies on its own once the other side stops sending', async () => {
  const { clock, replies, send } = gateHarness();
  send(false, 'halo');
  send(false, 'tes');
  send(true, 'jirayut?');
  await settle();
  assert.equal(replies.length, 3);
  clock.t += 60 * 60 * 1000;
  await settle();
  assert.equal(replies.length, 3);
});
