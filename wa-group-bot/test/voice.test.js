// Voice note (fitur 1): transcribe Groq Whisper + bales suara (ElevenLabs, fallback gTTS);
// DM selalu dijawab, grup hanya kalau reply/mention bot; tanpa key TTS -> teks biasa.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { speakText, transcribeAudio } from '../src/voice.js';
import { AGUNG, BOT, GROUP, harness } from './harness.js';

const vn = (chatJid, { from = AGUNG, name = 'Agung', quoted = false } = {}) => {
  const contextInfo = quoted
    ? { quotedMessage: { conversation: 'halo' }, participant: BOT }
    : undefined;
  return {
    key: { id: `VN${Math.random()}`, remoteJid: chatJid, fromMe: false, ...(chatJid.endsWith('@g.us') ? { participant: from } : {}) },
    pushName: name,
    messageTimestamp: 1_800_000_000,
    message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, ...(contextInfo ? { contextInfo } : {}) } },
  };
};

test('voice: transcribeAudio — FormData ke Groq (file voice.ogg + model whisper-large-v3-turbo)', async () => {
  let seen = {};
  const fetchImpl = async (url, opts) => {
    seen = { url, auth: opts.headers.Authorization, method: opts.method };
    const form = opts.body;
    seen.model = form.get('model');
    const file = form.get('file');
    seen.fileName = file.name;
    seen.fileType = file.type;
    seen.fileSize = file.size;
    return { ok: true, json: async () => ({ text: 'halo jirayut' }) };
  };
  const r = await transcribeAudio({ audio: Buffer.from('fake-audio'), mimetype: 'audio/ogg', apiKey: 'groq-test', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'halo jirayut');
  assert.equal(seen.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(seen.auth, 'Bearer groq-test');
  assert.equal(seen.method, 'POST');
  assert.equal(seen.model, 'whisper-large-v3-turbo');
  assert.equal(seen.fileName, 'voice.ogg');
  assert.equal(seen.fileType, 'audio/ogg');
  assert.equal(seen.fileSize, 10);
  // Tanpa key -> { ok: false, configured: false }; HTTP 429 -> busy.
  assert.deepEqual(await transcribeAudio({ audio: Buffer.from('x'), apiKey: '', fetchImpl }), { ok: false, configured: false });
  const busy = await transcribeAudio({
    audio: Buffer.from('x'), apiKey: 'k',
    fetchImpl: async () => ({ ok: false, status: 429 }),
  });
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);
});

test('voice: speakText — POST ElevenLabs, model eleven_multilingual_v2, teks dipotong 500 karakter', async () => {
  let seen = {};
  const fetchImpl = async (url, opts) => {
    seen = { url, key: opts.headers['xi-api-key'], body: JSON.parse(opts.body) };
    return { ok: true, arrayBuffer: async () => Buffer.from('mp3-bytes') };
  };
  const r = await speakText('halo apa kabar', { apiKey: 'el-test', voiceId: 'voice123', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.audio.toString(), 'mp3-bytes');
  assert.match(seen.url, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/voice123\?output_format=mp3_44100_128$/);
  assert.equal(seen.key, 'el-test');
  assert.equal(seen.body.model_id, 'eleven_multilingual_v2');
  assert.equal(seen.body.text, 'halo apa kabar');
  const long = await speakText('x'.repeat(600), { apiKey: 'el-test', fetchImpl });
  assert.equal(long.ok, true);
  assert.equal(seen.body.text.length, 500);
  assert.deepEqual(await speakText('halo', { apiKey: '', fetchImpl }), { ok: false, configured: false });
});

test('voice: DM voice note -> transkrip dijawab, bales pake suara (ptt: true)', async () => {
  let spoke = 0;
  const h = harness({
    downloadAudio: async () => Buffer.from('fake-audio'),
    transcribe: async () => ({ ok: true, text: 'halo jirayut, lagi apa' }),
    speak: async (text) => { spoke += 1; return { ok: true, audio: Buffer.from('tts-audio'), mimetype: 'audio/mp4', backend: 'elevenlabs' }; },
  });
  const action = await h.bot.handleMessage(vn(AGUNG));
  assert.equal(action, 'voice');
  await h.bot.idle();
  assert.equal(spoke, 1);
  const audioSends = h.sent.filter((s) => s.content.audio);
  assert.equal(audioSends.length, 1);
  assert.equal(audioSends[0].content.ptt, true);
  assert.equal(audioSends[0].content.mimetype, 'audio/mp4');
  assert.equal(audioSends[0].content.audio.toString(), 'tts-audio');
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].question, /halo jirayut, lagi apa/);
});

test('voice: grup VN dijawab juga (balas semua); dengan reply ke bot tetap dijawab', async () => {
  const h = harness({
    downloadAudio: async () => Buffer.from('fake-audio'),
    transcribe: async () => ({ ok: true, text: 'halo' }),
    speak: async () => ({ ok: true, audio: Buffer.from('tts'), mimetype: 'audio/mp4', backend: 'elevenlabs' }),
  });
  assert.equal(await h.bot.handleMessage(vn(GROUP)), 'voice');
  await h.bot.idle();
  assert.equal(h.sent.filter((s) => s.content.audio).length, 1);
  assert.equal(await h.bot.handleMessage(vn(GROUP, { quoted: true })), 'voice');
  await h.bot.idle();
  assert.equal(h.sent.filter((s) => s.content.audio).length, 2);
});

test('voice: tanpa key TTS -> jawab teks biasa; transkrip gagal -> balasan jujur', async () => {
  const h = harness({
    downloadAudio: async () => Buffer.from('fake-audio'),
    transcribe: async () => ({ ok: true, text: 'halo' }),
    speak: async () => ({ ok: false, configured: false }), // ElevenLabs + gTTS sama-sama tidak ada
  });
  await h.bot.handleMessage(vn(AGUNG));
  await h.bot.idle();
  assert.equal(h.sent.filter((s) => s.content.audio).length, 0);
  assert.equal(h.sent.filter((s) => typeof s.content.text === 'string').length, 1);
  assert.match(h.texts()[0], /jawab: halo/);

  const h2 = harness({
    downloadAudio: async () => Buffer.from('fake-audio'),
    transcribe: async () => ({ ok: false, configured: true }),
  });
  await h2.bot.handleMessage(vn(AGUNG));
  await h2.bot.idle();
  assert.equal(h2.sent.filter((s) => typeof s.content.text === 'string').length, 1); // reaksi 👍 tidak dihitung
  assert.match(h2.texts()[0], /nggak bisa gue dengerin|gagal/i);
});

test('voice: pesan teks biasa TIDAK dibalas suara (speak tidak dipanggil)', async () => {
  let spoke = 0;
  const h = harness({ speak: async () => { spoke += 1; return { ok: true, audio: Buffer.from('x') }; } });
  await h.bot.handleMessage(h.incoming(AGUNG, 'halo apa kabar'));
  await h.bot.idle();
  assert.equal(spoke, 0);
  assert.equal(h.sent.filter((s) => s.content.audio).length, 0);
});
