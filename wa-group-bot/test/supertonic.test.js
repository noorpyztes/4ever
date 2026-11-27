// Supertonic 3 TTS lokal gratis: ElevenLabs -> Supertonic (Bahasa Indonesia) -> Kokoro -> gTTS.
// Semua tes di sini pakai runner/convert mock — model asli (~400MB) TIDAK di-load di tes;
// smoke test model asli dilakukan manual terpisah (lihat laporan).
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { test } from 'node:test';

import { SUPERTONIC_MIMETYPE, defaultSupertonicCacheDir, defaultSupertonicScript, speakSupertonic } from '../src/supertonic.js';
import { KOKORO_MIMETYPE } from '../src/kokoro.js';
import { GTTS_MIMETYPE } from '../src/gtts.js';
import { speakVoice } from '../src/voice.js';

// Runner tiruan: menulis WAV palsu ke outPath, mencatat argumen yang diterima.
function fakeRunner(seen) {
  return async (args) => {
    Object.assign(seen, args);
    await writeFile(args.outPath, Buffer.from('fake-wav'));
    return { ok: true, durationS: 1.5 };
  };
}
const fakeConvert = async (args) => {
  await writeFile(args[args.length - 1], Buffer.from('fake-ogg'));
};

test('supertonic: speakSupertonic — runner mock + convert mock -> Opus/OGG, voice F1, lang id, teks dipotong 500', async () => {
  const seen = {};
  const r = await speakSupertonic('halo apa kabar bro', { runImpl: fakeRunner(seen), convertImpl: fakeConvert });
  assert.equal(r.ok, true);
  assert.equal(r.mimetype, SUPERTONIC_MIMETYPE);
  assert.equal(r.audio.toString(), 'fake-ogg');
  assert.equal(seen.text, 'halo apa kabar bro');
  assert.equal(seen.voice, 'F1');
  assert.equal(seen.lang, 'id');
  assert.match(seen.script, /supertonic-tts\.py$/);
  assert.match(seen.modelDir, /supertonic-cache$/);
  // Teks panjang dipotong 500 karakter (sama seperti ElevenLabs/Kokoro).
  const long = await speakSupertonic('x'.repeat(600), { runImpl: fakeRunner(seen), convertImpl: fakeConvert });
  assert.equal(long.ok, true);
  assert.equal([...seen.text].length, 500);
  // Teks kosong -> gagal (jangan render audio kosong).
  assert.equal((await speakSupertonic('   ', { runImpl: fakeRunner(seen), convertImpl: fakeConvert })).ok, false);
});

test('supertonic: runner gagal -> { ok: false } dan onError dipanggil; SUPERTONIC_ENABLED=0 -> disabled tanpa spawn', async () => {
  let errors = 0;
  const badRunner = async () => { throw new Error('python tidak ada'); };
  const r = await speakSupertonic('halo', { runImpl: badRunner, convertImpl: fakeConvert, onError: () => { errors += 1; } });
  assert.equal(r.ok, false);
  assert.equal(errors, 1);

  let ran = 0;
  const countingRunner = async (args) => { ran += 1; await writeFile(args.outPath, Buffer.from('fake-wav')); return { ok: true }; };
  const prev = process.env.SUPERTONIC_ENABLED;
  process.env.SUPERTONIC_ENABLED = '0';
  try {
    const disabled = await speakSupertonic('halo', { runImpl: countingRunner, convertImpl: fakeConvert });
    assert.equal(disabled.ok, false);
    assert.equal(disabled.reason, 'disabled');
    assert.equal(ran, 0); // runner tidak dipanggil sama sekali
  } finally {
    if (prev === undefined) delete process.env.SUPERTONIC_ENABLED;
    else process.env.SUPERTONIC_ENABLED = prev;
  }
});

test('supertonic: render yang lagi jalan -> panggilan kedua langsung { ok: false, reason: busy }', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered = false;
  const runner = async (args) => {
    entered = true;
    await gate;
    await writeFile(args.outPath, Buffer.from('fake-wav'));
    return { ok: true };
  };
  const first = speakSupertonic('halo satu', { runImpl: runner, convertImpl: fakeConvert });
  while (!entered) await new Promise((resolve) => { setTimeout(resolve, 5); });
  const second = await speakSupertonic('halo dua', { runImpl: runner, convertImpl: fakeConvert });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'busy');
  release();
  assert.equal((await first).ok, true);
});

test('supertonic: render melebihi timeout -> { ok: false } (jatuh ke Kokoro di speakVoice)', async () => {
  const runner = async () => new Promise(() => {}); // tidak pernah selesai
  const r = await speakSupertonic('halo', { runImpl: runner, convertImpl: fakeConvert, timeoutMs: 50 });
  assert.equal(r.ok, false);
});

test('supertonic: defaultSupertonicCacheDir + defaultSupertonicScript — di repo, path relatif', () => {
  assert.equal(basename(defaultSupertonicCacheDir()), 'supertonic-cache');
  assert.match(defaultSupertonicCacheDir(), /wa-group-bot.supertonic-cache$/);
  assert.equal(basename(defaultSupertonicScript()), 'supertonic-tts.py');
  assert.match(defaultSupertonicScript(), /wa-group-bot.scripts.supertonic-tts\.py$/);
});

test('supertonic: speakVoice — urutan ElevenLabs > Supertonic > Kokoro > gTTS', async () => {
  const elOk = async () => ({ ok: true, audio: Buffer.from('el-audio') });
  const superOk = async () => ({ ok: true, audio: Buffer.from('super-audio'), mimetype: SUPERTONIC_MIMETYPE });
  const kokoroOk = async () => ({ ok: true, audio: Buffer.from('kokoro-audio'), mimetype: KOKORO_MIMETYPE });
  const gttsOk = async () => ({ ok: true, audio: Buffer.from('gtts-audio'), mimetype: GTTS_MIMETYPE });
  let superCalls = 0;
  let kokoroCalls = 0;
  let gttsCalls = 0;
  const superCount = async (...args) => { superCalls += 1; return superOk(...args); };
  const kokoroCount = async (...args) => { kokoroCalls += 1; return kokoroOk(...args); };
  const gttsCount = async (...args) => { gttsCalls += 1; return gttsOk(...args); };
  const noSuper = async () => ({ ok: false });

  // ElevenLabs berhasil -> Supertonic + Kokoro + gTTS tidak dipanggil.
  const first = await speakVoice('halo', { elevenlabs: elOk, supertonic: superCount, kokoro: kokoroCount, gtts: gttsCount });
  assert.equal(first.backend, 'elevenlabs');
  assert.equal(superCalls, 0);
  assert.equal(kokoroCalls, 0);
  assert.equal(gttsCalls, 0);

  // ElevenLabs gagal -> Supertonic dipakai, Kokoro + gTTS tidak dipanggil.
  const second = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: superCount,
    kokoro: kokoroCount,
    gtts: gttsCount,
  });
  assert.equal(second.ok, true);
  assert.equal(second.backend, 'supertonic');
  assert.equal(second.mimetype, SUPERTONIC_MIMETYPE);
  assert.equal(second.audio.toString(), 'super-audio');
  assert.equal(superCalls, 1);
  assert.equal(kokoroCalls, 0);
  assert.equal(gttsCalls, 0);

  // Supertonic gagal -> Kokoro dipakai.
  const third = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: async () => ({ ok: false, reason: 'busy' }),
    kokoro: kokoroCount,
    gtts: gttsCount,
  });
  assert.equal(third.backend, 'kokoro');
  assert.equal(kokoroCalls, 1);
  assert.equal(gttsCalls, 0);

  // Supertonic dimatikan (null) -> langsung Kokoro.
  const fourth = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: null,
    kokoro: kokoroCount,
    gtts: gttsCount,
  });
  assert.equal(fourth.backend, 'kokoro');
  assert.equal(kokoroCalls, 2);

  // Kokoro gagal -> gTTS dipakai.
  const fifth = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: noSuper,
    kokoro: async () => ({ ok: false, reason: 'busy' }),
    gtts: gttsCount,
  });
  assert.equal(fifth.backend, 'gtts');
  assert.equal(gttsCalls, 1);

  // Semuanya gagal -> { ok: false } (bot jatuh ke teks biasa).
  const allFail = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: noSuper,
    kokoro: async () => ({ ok: false }),
    gtts: async () => ({ ok: false }),
  });
  assert.equal(allFail.ok, false);
});

test('supertonic: speakVoice — teks PII di-redact sebelum sampai ke backend TTS', async () => {
  let got = '';
  const capture = async (text) => { got = text; return { ok: true, audio: Buffer.from('x') }; };
  await speakVoice('hubungi gue di 081234567890 ya', {
    elevenlabs: capture,
    supertonic: async () => ({ ok: false }),
    kokoro: async () => ({ ok: false }),
    gtts: async () => ({ ok: false }),
  });
  assert.match(got, /\[NO_HP\]/);
  assert.doesNotMatch(got, /081234567890/);
  // Teks biasa (harga, tanggal) lolos utuh.
  got = '';
  await speakVoice('harganya Rp25.000, tanggal 25 November 2026', {
    elevenlabs: capture,
    supertonic: async () => ({ ok: false }),
    kokoro: async () => ({ ok: false }),
    gtts: async () => ({ ok: false }),
  });
  assert.equal(got, 'harganya Rp25.000, tanggal 25 November 2026');
});
