// gTTS sebagai fallback TTS gratis (B): ElevenLabs dulu, gagal/tidak ada key -> gTTS (Opus/OGG).
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { buildGttsUrl, buildOpusArgs, chunkText, fetchGttsChunk, GTTS_MIMETYPE, speakGtts } from '../src/gtts.js';
import { speakVoice } from '../src/voice.js';

const fakeMp3 = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]);

test('gtts: chunkText — pendek 1 potong; panjang dipecah <=190 karakter per potong', () => {
  assert.deepEqual(chunkText('halo apa kabar'), ['halo apa kabar']);
  const long = 'Kata '.repeat(60); // 300 karakter, tanpa titik
  const chunks = chunkText(long);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok([...c].length <= 190, c.length);
  assert.equal(chunks.join(' ').replace(/\s+/g, ' ').trim(), long.trim());
  const sentences = 'Kalimat pertama ini sengaja dibuat sangat panjang sekali supaya potongannya terisi penuh dan tidak muat digabung dengan kalimat lain. Kalimat kedua ini juga dibuat sangat panjang sekali supaya dia juga harus berdiri sendiri sebagai potongan tersendiri.';
  const split = chunkText(sentences);
  assert.ok(split.length >= 2);
  for (const c of split) assert.ok([...c].length <= 190, c.length);
  assert.equal(split.join(' ').replace(/\s+/g, ' ').trim(), sentences.trim());
  assert.deepEqual(chunkText(''), []);
});

test('gtts: buildGttsUrl — endpoint translate_tts, bahasa id, total/idx', () => {
  const url = buildGttsUrl('halo dunia', { index: 1, total: 3 });
  assert.match(url, /^https:\/\/translate\.google\.com\/translate_tts\?/);
  assert.match(url, /tl=id/);
  assert.match(url, /q=halo\+dunia/); // URLSearchParams meng-encode spasi jadi +
  assert.match(url, /total=3/);
  assert.match(url, /idx=1/);
  const args = buildOpusArgs('/tmp/in.mp3', '/tmp/out.ogg');
  assert.ok(args.includes('libopus'));
  assert.ok(args.includes('/tmp/in.mp3'));
  assert.equal(args[args.length - 1], '/tmp/out.ogg');
});

test('gtts: fetchGttsChunk — sukses kembalikan audio; HTTP 403/429 -> { ok: false }', async () => {
  const goodFetch = async (url) => {
    assert.match(url, /translate_tts/);
    return { ok: true, arrayBuffer: async () => fakeMp3 };
  };
  const ok = await fetchGttsChunk('halo', { fetchImpl: goodFetch });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.audio, fakeMp3);
  const blockedFetch = async () => ({ ok: false, status: 429 });
  const blocked = await fetchGttsChunk('halo', { fetchImpl: blockedFetch });
  assert.equal(blocked.ok, false);
  const throwingFetch = async () => { throw new Error('jaringan putus'); };
  assert.equal((await fetchGttsChunk('halo', { fetchImpl: throwingFetch })).ok, false);
});

test('gtts: speakGtts — potongan di-fetch semua, digabung, dikonversi ke Opus/OGG', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, arrayBuffer: async () => fakeMp3 };
  };
  const convertImpl = async (args) => {
    await writeFile(args[args.length - 1], Buffer.from('fake-ogg'));
  };
  const r = await speakGtts('halo apa kabar, lagi apa hari ini', { fetchImpl, convertImpl });
  assert.equal(r.ok, true);
  assert.equal(r.mimetype, GTTS_MIMETYPE);
  assert.equal(r.audio.toString(), 'fake-ogg');
  assert.equal(seen.length, 1); // teks pendek: satu potong
  // Teks panjang -> beberapa potong.
  seen.length = 0;
  const r2 = await speakGtts('Kata '.repeat(60), { fetchImpl, convertImpl });
  assert.equal(r2.ok, true);
  assert.ok(seen.length > 1);
  // Satu potong gagal -> keseluruhan gagal (jangan kirim audio setengah).
  const failFetch = async () => ({ ok: false, status: 403 });
  assert.equal((await speakGtts('halo', { fetchImpl: failFetch, convertImpl })).ok, false);
});

test('gtts: speakVoice — ElevenLabs -> Supertonic -> Kokoro -> gTTS', async () => {
  const elevenOk = async () => ({ ok: true, audio: Buffer.from('el-audio') });
  const gttsOk = async () => ({ ok: true, audio: Buffer.from('gtts-audio'), mimetype: GTTS_MIMETYPE });
  let gttsCalls = 0;
  const gttsCount = async () => { gttsCalls += 1; return gttsOk(); };
  let kokoroCalls = 0;
  const kokoroFail = async () => { kokoroCalls += 1; return { ok: false }; };
  let supertonicCalls = 0;
  // Supertonic WAJIB di-mock gagal di tes ini: implementasi aslinya dicek dari
  // model/venv di mesin — di VPS modelnya ADA (386MB) jadi speakVoice nyata
  // mengembalikan 'supertonic', sedangkan di VM dev tidak ada (jatuh ke gTTS).
  // Tanpa mock ini tesnya lolos lokal tapi gagal di VPS (19:05 25 Nov, 334/335).
  const supertonicFail = async () => { supertonicCalls += 1; return { ok: false }; };

  const first = await speakVoice('halo', { elevenlabs: elevenOk, supertonic: supertonicFail, kokoro: kokoroFail, gtts: gttsCount });
  assert.equal(first.ok, true);
  assert.equal(first.backend, 'elevenlabs');
  assert.equal(first.mimetype, 'audio/mp4');
  assert.equal(gttsCalls, 0); // ElevenLabs berhasil -> gTTS tidak dipanggil
  assert.equal(kokoroCalls, 0); // ...dan Kokoro juga tidak dipanggil
  assert.equal(supertonicCalls, 0); // ...dan Supertonic juga tidak dipanggil

  const noKey = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: supertonicFail,
    kokoro: kokoroFail,
    gtts: gttsCount,
  });
  assert.equal(noKey.ok, true);
  assert.equal(noKey.backend, 'gtts');
  assert.equal(noKey.mimetype, GTTS_MIMETYPE);
  assert.equal(gttsCalls, 1);
  assert.equal(kokoroCalls, 1); // ElevenLabs tanpa key -> Supertonic dicoba dulu, gagal, baru Kokoro, baru gTTS
  assert.equal(supertonicCalls, 1);

  const elError = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: supertonicFail,
    kokoro: kokoroFail,
    gtts: gttsCount,
  });
  assert.equal(elError.backend, 'gtts');
  assert.equal(gttsCalls, 2);
  assert.equal(kokoroCalls, 2);
  assert.equal(supertonicCalls, 2);

  // Supertonic berhasil -> dipakai, Kokoro + gTTS tidak dipanggil (urutan rantai).
  const stOk = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: false }),
    supertonic: async () => ({ ok: true, audio: Buffer.from('st-audio'), mimetype: 'audio/wav' }),
    kokoro: kokoroFail,
    gtts: gttsCount,
  });
  assert.equal(stOk.ok, true);
  assert.equal(stOk.backend, 'supertonic');
  assert.equal(gttsCalls, 2);
  assert.equal(kokoroCalls, 2);

  // Semuanya gagal -> { ok: false } (bot jatuh ke teks biasa).
  const bothFail = await speakVoice('halo', {
    elevenlabs: async () => ({ ok: false, configured: true }),
    supertonic: supertonicFail,
    kokoro: kokoroFail,
    gtts: async () => ({ ok: false }),
  });
  assert.equal(bothFail.ok, false);
});
