// Kokoro TTS lokal gratis: ElevenLabs -> Kokoro -> gTTS (hanya untuk bales voice note).
// Semua tes di sini pakai loader/convert mock — model asli (~89MB) TIDAK di-load di tes;
// smoke test model asli dilakukan manual terpisah (lihat laporan).
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { test } from 'node:test';

import { KOKORO_MIMETYPE, defaultKokoroCacheDir, speakKokoro } from '../src/kokoro.js';
import { GTTS_MIMETYPE } from '../src/gtts.js';
import { speakVoice } from '../src/voice.js';
import { AGUNG, harness } from './harness.js';

// TTS tiruan: generate() mengembalikan RawAudio tiruan (save menulis WAV palsu).
function fakeTts(seen) {
  return {
    generate: async (text, { voice } = {}) => {
      seen.text = text;
      seen.voice = voice;
      return { save: async (path) => { await writeFile(path, Buffer.from('fake-wav')); } };
    },
  };
}
const fakeConvert = async (args) => {
  await writeFile(args[args.length - 1], Buffer.from('fake-ogg'));
};

test('kokoro: speakKokoro — loader mock + convert mock -> Opus/OGG, voice af_heart, teks dipotong 500', async () => {
  const seen = {};
  const loader = async () => fakeTts(seen);
  const r = await speakKokoro('halo apa kabar', { loader, convertImpl: fakeConvert });
  assert.equal(r.ok, true);
  assert.equal(r.mimetype, KOKORO_MIMETYPE);
  assert.equal(r.audio.toString(), 'fake-ogg');
  assert.equal(seen.text, 'halo apa kabar');
  assert.equal(seen.voice, 'af_heart');
  // Teks panjang dipotong 500 karakter (sama seperti ElevenLabs).
  const long = await speakKokoro('x'.repeat(600), { loader: async () => fakeTts(seen), convertImpl: fakeConvert });
  assert.equal(long.ok, true);
  assert.equal([...seen.text].length, 500);
  // Teks kosong -> gagal (jangan render audio kosong).
  assert.equal((await speakKokoro('   ', { loader, convertImpl: fakeConvert })).ok, false);
});

test('kokoro: loader gagal -> { ok: false } dan onError dipanggil; KOKORO_ENABLED=0 -> disabled tanpa load', async () => {
  let errors = 0;
  const badLoader = async () => { throw new Error('model corrupt'); };
  const r = await speakKokoro('halo', { loader: badLoader, convertImpl: fakeConvert, onError: () => { errors += 1; } });
  assert.equal(r.ok, false);
  assert.equal(errors, 1);

  let loaded = 0;
  const countingLoader = async () => { loaded += 1; return fakeTts({}); };
  const prev = process.env.KOKORO_ENABLED;
  process.env.KOKORO_ENABLED = '0';
  try {
    const disabled = await speakKokoro('halo', { loader: countingLoader, convertImpl: fakeConvert });
    assert.equal(disabled.ok, false);
    assert.equal(disabled.reason, 'disabled');
    assert.equal(loaded, 0); // loader tidak dipanggil sama sekali
  } finally {
    if (prev === undefined) delete process.env.KOKORO_ENABLED;
    else process.env.KOKORO_ENABLED = prev;
  }
});

test('kokoro: generate yang lagi jalan -> panggilan kedua langsung { ok: false, reason: busy }', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered = false;
  const tts = {
    generate: async () => {
      entered = true;
      await gate;
      return { save: async (path) => { await writeFile(path, Buffer.from('fake-wav')); } };
    },
  };
  const loader = async () => tts;
  const first = speakKokoro('halo satu', { loader, convertImpl: fakeConvert });
  while (!entered) await new Promise((resolve) => { setTimeout(resolve, 5); });
  const second = await speakKokoro('halo dua', { loader, convertImpl: fakeConvert });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'busy');
  release();
  assert.equal((await first).ok, true);
});

test('kokoro: generate melebihi timeout -> { ok: false } (jatuh ke gTTS di speakVoice)', async () => {
  const tts = { generate: async () => new Promise(() => {}) }; // tidak pernah selesai
  const r = await speakKokoro('halo', { loader: async () => tts, convertImpl: fakeConvert, timeoutMs: 50, loadTimeoutMs: 1000 });
  assert.equal(r.ok, false);
});

test('kokoro: defaultKokoroCacheDir — di repo, bukan di node_modules', () => {
  assert.equal(basename(defaultKokoroCacheDir()), 'kokoro-cache');
  assert.match(defaultKokoroCacheDir(), /wa-group-bot.kokoro-cache$/);
});

test('kokoro: speakVoice — urutan ElevenLabs > Kokoro > gTTS', async () => {
  const elOk = async () => ({ ok: true, audio: Buffer.from('el-audio') });
  const kokoroOk = async () => ({ ok: true, audio: Buffer.from('kokoro-audio'), mimetype: KOKORO_MIMETYPE });
  const gttsOk = async () => ({ ok: true, audio: Buffer.from('gtts-audio'), mimetype: GTTS_MIMETYPE });
  let kokoroCalls = 0;
  let gttsCalls = 0;
  const kokoroCount = async (...args) => { kokoroCalls += 1; return kokoroOk(...args); };
  const gttsCount = async (...args) => { gttsCalls += 1; return gttsOk(...args); };

  // ElevenLabs berhasil -> Kokoro + gTTS tidak dipanggil.
  const first = await speakVoice('halo', { elevenlabs: elOk, kokoro: kokoroCount, gtts: gttsCount });
  assert.equal(first.backend, 'elevenlabs');
  assert.equal(first.mimetype, 'audio/mp4');
  assert.equal(kokoroCalls, 0);
  assert.equal(gttsCalls, 0);

  // ElevenLabs gagal -> Kokoro dipakai, gTTS tidak dipanggil.
  // (supertonic di-mock gagal supaya tes ini tidak men-spawn Python asli.)
  const second = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: async () => ({ ok: false }),
    kokoro: kokoroCount,
    gtts: gttsCount,
  });
  assert.equal(second.ok, true);
  assert.equal(second.backend, 'kokoro');
  assert.equal(second.mimetype, KOKORO_MIMETYPE);
  assert.equal(second.audio.toString(), 'kokoro-audio');
  assert.equal(kokoroCalls, 1);
  assert.equal(gttsCalls, 0);

  // Kokoro gagal -> gTTS dipakai.
  const third = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: async () => ({ ok: false }),
    kokoro: async () => ({ ok: false, reason: 'busy' }),
    gtts: gttsCount,
  });
  assert.equal(third.backend, 'gtts');
  assert.equal(gttsCalls, 1);

  // Kokoro dimatikan (null) -> langsung gTTS.
  const fourth = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: async () => ({ ok: false }),
    kokoro: null,
    gtts: gttsCount,
  });
  assert.equal(fourth.backend, 'gtts');
  assert.equal(gttsCalls, 2);

  // Ketiganya gagal -> { ok: false } (bot jatuh ke teks biasa).
  const allFail = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: async () => ({ ok: false }),
    kokoro: async () => ({ ok: false }),
    gtts: async () => ({ ok: false }),
  });
  assert.equal(allFail.ok, false);
});

test('kokoro: bot — VN dibalas suara Kokoro (ptt: true, mimetype Opus/OGG)', async () => {
  const h = harness({
    downloadAudio: async () => Buffer.from('fake-audio'),
    transcribe: async () => ({ ok: true, text: 'halo jirayut' }),
    speak: async () => ({ ok: true, audio: Buffer.from('kokoro-ogg'), mimetype: KOKORO_MIMETYPE, backend: 'kokoro' }),
  });
  const msg = {
    key: { id: 'VN-kokoro', remoteJid: AGUNG, fromMe: false },
    pushName: 'Agung',
    messageTimestamp: 1_800_000_000,
    message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } },
  };
  assert.equal(await h.bot.handleMessage(msg), 'voice');
  await h.bot.idle();
  const audioSends = h.sent.filter((s) => s.content.audio);
  assert.equal(audioSends.length, 1);
  assert.equal(audioSends[0].content.ptt, true);
  assert.equal(audioSends[0].content.mimetype, KOKORO_MIMETYPE);
  assert.equal(audioSends[0].content.audio.toString(), 'kokoro-ogg');
});
