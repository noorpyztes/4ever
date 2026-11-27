import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createBot } from '../src/bot.js';
import { DOWNLOAD_ACK_REPLY, DOWNLOAD_COOLDOWN_MS } from '../src/config.js';
import { execFileSync } from 'node:child_process';
import { DownloadError, downloadFailureReply, downloadVideo, ffmpegArgs, findVideoLink, hasFastStart, probeVideo, toWhatsAppMp4, ytDlpArgs } from '../src/download.js';
import { decide } from '../src/logic.js';

const BOT = '62881080031261:5@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const AGUNG = '6281234567890@s.whatsapp.net';
const BUDI = '6289999999999@s.whatsapp.net';
const TIKTOK = 'https://www.tiktok.com/@tiktok/video/7106594312292453675';
const DIRECT = 'https://v16.tikwm.example/video.mp4';

test('findVideoLink: supported links only', () => {
  assert.equal(findVideoLink(`nih ${TIKTOK}?lang=id.`).platform, 'tiktok');
  assert.equal(findVideoLink('https://vt.tiktok.com/ZSabc123/').platform, 'tiktok');
  assert.equal(findVideoLink('https://www.facebook.com/reel/123456').platform, 'facebook');
  assert.equal(findVideoLink('https://fb.watch/abcDEF/').platform, 'facebook');
  assert.equal(findVideoLink('https://www.facebook.com/video/video.php?v=123').platform, 'facebook');
  assert.equal(findVideoLink('https://www.facebook.com/share/r/1Abc/').platform, 'facebook');
  assert.equal(findVideoLink('https://www.instagram.com/reel/Cabc123/?igsh=x').platform, 'instagram');
  assert.equal(findVideoLink('https://youtube.com/shorts/aqz-KE-bpKQ').platform, 'youtube');
  for (const no of [
    'https://www.tiktok.com/@tiktok', 'https://www.instagram.com/jokowi/', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    'https://4ever.ai.id/', 'https://tiktok.com.evil.example/@a/video/1', 'https://evil.example/?u=https://x', 'tiktok.com saja', '',
  ]) assert.equal(findVideoLink(no), null, no);
});

test('decide: a link is downloaded in a DM, in a group only on a mention or a reply to the bot', () => {
  const base = { senderJid: AGUNG, botJids: [BOT], text: TIKTOK, messageTimestamp: 1_800_000_000, now: 1_800_000_000_000 };
  assert.equal(decide({ ...base, chatJid: AGUNG }).action, 'download');
  // Link polos di grup tidak di-download (tetap butuh mention/reply), tapi pesannya
  // tetap dijawab AI — balas semua.
  assert.equal(decide({ ...base, chatJid: GROUP }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: GROUP, mentionedJids: [BOT] }).action, 'download');
  assert.equal(decide({ ...base, chatJid: GROUP, quotedSenderJid: BOT }).action, 'download');
  assert.equal(decide({ ...base, chatJid: GROUP, quotedSenderJid: BUDI }).action, 'ai');
});

const response = (body, { status = 200, headers = {} } = {}) => new Response(body, { status, headers });
const tikwm = (data) => response(JSON.stringify({ code: 0, msg: 'success', data }));
// Stands in for the ffmpeg re-encode: the downloaded bytes are passed on unchanged.
const asIs = async (path) => ({ path, size: statSync(path).size });

test('downloadVideo: TikTok through tikwm saves the file', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    const calls = [];
    const file = await downloadVideo(findVideoLink(TIKTOK), {
      workDir: work, transcodeImpl: asIs,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return calls.length === 1 ? tikwm({ play: DIRECT, size: 5, title: 'kodok' }) : response('VIDEO');
      },
      runYtDlpImpl: async () => assert.fail('yt-dlp tidak boleh dipanggil'),
    });
    assert.match(calls[0], /tikwm\.com\/api\/\?url=https%3A%2F%2Fwww\.tiktok\.com/);
    assert.equal(calls[1], DIRECT);
    assert.deepEqual([file.size, file.title, existsSync(file.path)], [5, 'kodok', true]);
    await file.cleanup();
    assert.deepEqual(readdirSync(work), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('downloadVideo: oversized file gives the direct link, by declared size and by actual bytes', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    const link = findVideoLink(TIKTOK);
    const declared = downloadVideo(link, { workDir: work, transcodeImpl: asIs, maxBytes: 10, fetchImpl: async () => tikwm({ play: DIRECT, size: 11 }) });
    await assert.rejects(declared, (e) => e.reason === 'too-large' && e.directUrl === DIRECT);
    let n = 0;
    const actual = downloadVideo(link, {
      workDir: work, transcodeImpl: asIs, maxBytes: 10, fetchImpl: async () => ((n += 1) === 1 ? tikwm({ play: DIRECT }) : response('x'.repeat(50))),
    });
    await assert.rejects(actual, (e) => e.reason === 'too-large' && e.directUrl === DIRECT);
    assert.deepEqual(readdirSync(work), []);
    assert.match(downloadFailureReply(new DownloadError('too-large', 'x', { directUrl: DIRECT }), link), /kegedean[\s\S]*https:\/\/v16\.tikwm\.example\/video\.mp4/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('downloadVideo: tikwm down falls back to yt-dlp; yt-dlp login wall and skipped big file are reported as such', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    const writes = (args) => writeFileSync(args.at(-2).replace('%(ext)s', 'mp4'), 'VIDEO123');
    const ok = await downloadVideo(findVideoLink(TIKTOK), {
      workDir: work, transcodeImpl: asIs,
      fetchImpl: async () => response('down', { status: 503 }),
      runYtDlpImpl: async (args) => { writes(args); return { stdout: JSON.stringify({ title: 'dari yt-dlp', url: DIRECT }) }; },
    });
    assert.deepEqual([ok.size, ok.title], [8, 'dari yt-dlp']);
    await ok.cleanup();

    const reel = findVideoLink('https://www.instagram.com/reel/Cabc123/');
    const login = downloadVideo(reel, { workDir: work, transcodeImpl: asIs, runYtDlpImpl: async () => { throw new DownloadError('login', 'Instagram sent an empty media response'); } });
    await assert.rejects(login, (e) => e.reason === 'login');
    assert.match(downloadFailureReply(new DownloadError('login', 'x'), reel), /Instagram[\s\S]*login/);
    assert.doesNotMatch(downloadFailureReply(new DownloadError('login', 'x'), reel), /https?:/);

    const shorts = findVideoLink('https://youtube.com/shorts/aqz-KE-bpKQ');
    const big = downloadVideo(shorts, { workDir: work, transcodeImpl: asIs, maxBytes: 10, runYtDlpImpl: async () => ({ stdout: JSON.stringify({ filesize: 99, url: DIRECT }) }) });
    await assert.rejects(big, (e) => e.reason === 'too-large' && e.directUrl === DIRECT);
    const nothing = downloadVideo(shorts, { workDir: work, transcodeImpl: asIs, runYtDlpImpl: async () => ({ stdout: '{}' }) });
    await assert.rejects(nothing, (e) => e.reason === 'failed');
    assert.deepEqual(readdirSync(work), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('downloadVideo: the file is re-encoded to H.264 + AAC + faststart before it is returned (real ffmpeg)', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    // What a site can hand out: MPEG-4 Part 2 + MP3 in an MP4 whose index sits at the end.
    const writes = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=321x241:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', args.at(-2).replace('%(ext)s', 'mp4')]);
    const logs = [];
    const file = await downloadVideo(findVideoLink('https://www.instagram.com/reel/Cabc123/'), {
      workDir: work, log: (line) => logs.push(line),
      runYtDlpImpl: async (args) => { writes(args); return { stdout: JSON.stringify({ title: 'reel' }) }; },
    });
    const probe = await probeVideo(file.path);
    assert.deepEqual([probe.video, probe.audio, probe.pixFmt, probe.fastStart, probe.width, probe.height], ['h264', 'aac', 'yuv420p', true, 320, 240]);
    assert.equal(file.size, statSync(file.path).size);
    assert.equal(file.title, 'reel');
    assert.match(logs[0], /^ffprobe asli: .*video=mpeg4 audio=mp3 .*faststart=tidak/);
    assert.match(logs[1], /^ffprobe hasil: .*video=h264 audio=aac .*faststart=ya \d+KB/);
    await file.cleanup();
    assert.deepEqual(readdirSync(work), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('downloadVideo: a failed or unverifiable re-encode is an honest failure, never a file', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    const reel = findVideoLink('https://www.instagram.com/reel/Cabc123/');
    const broken = downloadVideo(reel, {
      workDir: work,
      runYtDlpImpl: async (args) => { writeFileSync(args.at(-2).replace('%(ext)s', 'mp4'), 'bukan video'); return { stdout: '{}' }; },
    });
    await assert.rejects(broken, (e) => e.reason === 'convert');
    assert.deepEqual(readdirSync(work), []);

    // ffmpeg "succeeds" but the result is VP9: rejected by the ffprobe check.
    const input = join(work, 'in.mp4');
    writeFileSync(input, 'x');
    writeFileSync(join(work, 'wa.mp4'), Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('moov')]));
    const vp9 = { format: { format_name: 'mov,mp4,m4a', duration: '1' }, streams: [{ codec_type: 'video', codec_name: 'vp9' }, { codec_type: 'audio', codec_name: 'aac' }] };
    const fake = async (bin) => ({ stdout: bin === 'ffprobe' ? JSON.stringify(vp9) : '' });
    await assert.rejects(toWhatsAppMp4(input, work, { runToolImpl: fake }), (e) => e.reason === 'convert' && /tidak lolos ffprobe/.test(e.message));
    const h264 = { ...vp9, streams: [{ codec_type: 'video', codec_name: 'h264' }] };
    const ok = async (bin) => ({ stdout: bin === 'ffprobe' ? JSON.stringify(h264) : '' });
    assert.equal((await toWhatsAppMp4(input, work, { runToolImpl: ok })).size, 8);
    await assert.rejects(toWhatsAppMp4(input, work, { runToolImpl: ok, maxBytes: 7, directUrl: DIRECT }), (e) => e.reason === 'too-large' && e.directUrl === DIRECT);

    const reply = downloadFailureReply(new DownloadError('convert', 'x'), reel);
    assert.match(reply, /gagal gue ubah ke format[\s\S]*instagram\.com\/reel\/Cabc123/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('ffmpegArgs and hasFastStart', async () => {
  const args = ffmpegArgs('in.mp4', 'out.mp4').join(' ');
  assert.match(args, /-c:v libx264 .*-pix_fmt yuv420p .*-c:a aac .*-movflags \+faststart .*out\.mp4$/);
  const work = mkdtempSync(join(tmpdir(), 'dl-test-'));
  try {
    const box = (type, payload = 0) => Buffer.concat([Buffer.from([0, 0, 0, 8 + payload]), Buffer.from(type), Buffer.alloc(payload)]);
    const write = (name, ...boxes) => { writeFileSync(join(work, name), Buffer.concat(boxes)); return join(work, name); };
    assert.equal(await hasFastStart(write('a', box('ftyp', 4), box('moov', 2), box('mdat', 9))), true);
    assert.equal(await hasFastStart(write('b', box('ftyp', 4), box('free'), box('mdat', 9), box('moov', 2))), false);
    assert.equal(await hasFastStart(write('c', Buffer.from('bukan video'))), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

function harness(fetchVideo) {
  let clock = 1_800_000_000_000;
  const sent = [];
  const cleaned = [];
  const bot = createBot({
    getSock: () => ({
      user: { id: BOT },
      sendPresenceUpdate: async () => {},
      sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: `O${sent.length}`, remoteJid: jid, fromMe: true }, message: {} }; },
    }),
    out: () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    ask: async () => assert.fail('AI tidak boleh dipanggil untuk link video'),
    fetchVideo: (link) => fetchVideo(link, cleaned),
  });
  let n = 0;
  const dm = (text, from = AGUNG) => ({ key: { id: `I${(n += 1)}`, remoteJid: from, fromMe: false }, pushName: 'Agung', messageTimestamp: Math.floor(clock / 1000), message: { conversation: text } });
  return { bot, sent, cleaned, dm, tick: (ms) => { clock += ms; } };
}
const fakeFile = (_link, cleaned) => ({ path: '/tmp/video.mp4', size: 2048, title: 'kodok', cleanup: async () => { cleaned.push(1); } });

test('bot: link in a DM → "Lagi di-download" then the video, into the same chat', async () => {
  const h = harness(async (link, cleaned) => fakeFile(link, cleaned));
  assert.equal(await h.bot.handleMessage(h.dm(`tolong ${TIKTOK}`)), 'download');
  await h.bot.idle();
  // Reaksi 👍 dikirim saat download dimulai; balasan teks/video tetap sama.
  const out = h.sent.filter((s) => s.content.text || s.content.video);
  assert.ok(h.sent.some((s) => s.content.react?.text === '👍'));
  assert.equal(out.length, 2);
  assert.equal(out[0].content.text, DOWNLOAD_ACK_REPLY);
  assert.deepEqual(out[1], { jid: AGUNG, content: { video: { url: '/tmp/video.mp4' }, mimetype: 'video/mp4', caption: 'kodok' } });
  assert.equal(h.cleaned.length, 1);
});

test('bot: failed download → honest reason, no video; the user may retry right away', async () => {
  let fail = true;
  const h = harness(async (link, cleaned) => {
    if (fail) throw new DownloadError('login', 'login required');
    return fakeFile(link, cleaned);
  });
  await h.bot.handleMessage(h.dm('https://www.instagram.com/reel/Cabc123/'));
  await h.bot.idle();
  const out = h.sent.filter((s) => s.content.text || s.content.video);
  assert.equal(out.length, 2);
  assert.match(out[1].content.text, /belum bisa gue download[\s\S]*login/);
  assert.ok(!h.sent.some((s) => s.content.video));
  fail = false;
  await h.bot.handleMessage(h.dm(TIKTOK));
  await h.bot.idle();
  assert.ok(h.sent.at(-1).content.video);
});

test('bot: oversized video → direct link and "kegedean" instead of the file', async () => {
  const h = harness(async () => { throw new DownloadError('too-large', 'besar', { directUrl: DIRECT }); });
  await h.bot.handleMessage(h.dm(TIKTOK));
  await h.bot.idle();
  const out = h.sent.filter((s) => s.content.text || s.content.video);
  assert.match(out[1].content.text, /kegedean/);
  assert.ok(out[1].content.text.includes(DIRECT));
  assert.ok(!h.sent.some((s) => s.content.video));
});

test('bot: one download per user per 2 minutes; another user is not affected', async () => {
  let downloads = 0;
  const h = harness(async (link, cleaned) => { downloads += 1; return fakeFile(link, cleaned); });
  await h.bot.handleMessage(h.dm(TIKTOK));
  await h.bot.idle();
  h.tick(30_000);
  await h.bot.handleMessage(h.dm(TIKTOK));
  await h.bot.idle();
  assert.equal(downloads, 1);
  assert.match(h.sent.at(-1).content.text, /maksimal 1 download per 2 menit[\s\S]*90 detik/);
  await h.bot.handleMessage(h.dm(TIKTOK, BUDI));
  await h.bot.idle();
  assert.equal(downloads, 2);
  h.tick(DOWNLOAD_COOLDOWN_MS);
  await h.bot.handleMessage(h.dm(TIKTOK));
  await h.bot.idle();
  assert.equal(downloads, 3);
});

test('review: yt-dlp prefers a rendition that fits the limit and always ends up with MP4', () => {
  const args = ytDlpArgs('https://youtube.com/shorts/x', '/tmp/d', 1000);
  const format = args[args.indexOf('-f') + 1].split('/');
  assert.equal(format[0], 'b[ext=mp4][vcodec^=avc][filesize<1000]');
  assert.ok(format.includes('bv*[vcodec^=avc][filesize<900]+ba[ext=m4a]'));
  // Portrait video (540x960) with separate tracks of unknown size, and any other split-only site.
  assert.ok(format.includes('bv*[vcodec^=avc][width<=720]+ba[ext=m4a]'));
  assert.equal(format.at(-1), 'bv*+ba');
  assert.equal(args[args.indexOf('--recode-video') + 1], 'mp4');
  assert.equal(args.at(-1), 'https://youtube.com/shorts/x');
});
