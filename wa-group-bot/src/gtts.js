// gTTS sebagai fallback TTS gratis (B): kalau ElevenLabs tidak ada key-nya atau error,
// jawaban voice note dirender lewat endpoint Google Translate TTS (tanpa key, tanpa
// dependency npm baru — fetch bawaan). Endpoint ini TIDAK resmi: Google bisa rate-limit
// atau memblokir kapan saja; kalau gagal, bot jatuh ke balasan teks biasa.
// Output gTTS adalah MP3; dikonversi ke Opus/OGG (format voice note WA) pakai ffmpeg.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  GTTS_LANG,
  GTTS_MAX_CHUNK_CHARS,
  GTTS_TIMEOUT_MS,
  GTTS_URL,
  GTTS_USER_AGENT,
} from './config.js';
import { runFfmpeg } from './video.js';

export const GTTS_MIMETYPE = 'audio/ogg; codecs=opus';

/** Pecah teks jadi potongan ≤ maxChars, di batas kalimat/kata (endpoint gTTS batas ~200 karakter). */
export function chunkText(text, maxChars = GTTS_MAX_CHUNK_CHARS) {
  const sentences = String(text ?? '').split(/(?<=[.!?\n])\s+/u).map((s) => s.trim()).filter(Boolean);
  const chunks = [];
  for (const sentence of sentences) {
    if ([...sentence].length <= maxChars) {
      const last = chunks[chunks.length - 1];
      if (last && [...last].length + 1 + [...sentence].length <= maxChars) {
        chunks[chunks.length - 1] = `${last} ${sentence}`;
      } else {
        chunks.push(sentence);
      }
      continue;
    }
    // Kalimat terlalu panjang: pecah per kata.
    let current = '';
    for (const word of sentence.split(/\s+/)) {
      if ([...current].length + 1 + [...word].length > maxChars && current) {
        chunks.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

export function buildGttsUrl(chunk, { index = 0, total = 1, lang = GTTS_LANG } = {}) {
  const params = new URLSearchParams({
    ie: 'UTF-8', client: 'gtx', q: chunk, tl: lang,
    total: String(total), idx: String(index), textlen: String([...chunk].length),
  });
  return `${GTTS_URL}?${params}`;
}

export function buildOpusArgs(inPath, outPath) {
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', inPath,
    '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1',
    outPath,
  ];
}

/** Satu potongan teks -> audio MP3 (Buffer). */
export async function fetchGttsChunk(chunk, { fetchImpl = globalThis.fetch, timeoutMs = GTTS_TIMEOUT_MS, lang = GTTS_LANG, index = 0, total = 1, onError = () => {} } = {}) {
  try {
    const res = await fetchImpl(buildGttsUrl(chunk, { index, total, lang }), {
      headers: { 'User-Agent': GTTS_USER_AGENT, Referer: 'https://translate.google.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`gTTS HTTP ${res.status}`);
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new Error('gTTS mengembalikan audio kosong');
    return { ok: true, audio };
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}

/**
 * Teks -> voice note Opus/OGG. Returns { ok: true, audio, mimetype } atau { ok: false }.
 * `convertImpl` default-nya ffmpeg asli; di tes bisa di-mock.
 */
export async function speakGtts(text, { fetchImpl, convertImpl = runFfmpeg, workDir = tmpdir(), timeoutMs = GTTS_TIMEOUT_MS, lang = GTTS_LANG, onError = () => {} } = {}) {
  const clean = String(text ?? '').trim();
  if (!clean) return { ok: false };
  const chunks = chunkText(clean);
  if (!chunks.length) return { ok: false };
  const parts = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const part = await fetchGttsChunk(chunks[i], { fetchImpl, timeoutMs, lang, index: i, total: chunks.length, onError });
    if (!part.ok) return { ok: false };
    parts.push(part.audio);
  }
  const mp3 = Buffer.concat(parts);
  const dir = await mkdtemp(join(workDir, 'jirayut-gtts-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const inPath = join(dir, 'in.mp3');
    const outPath = join(dir, 'out.ogg');
    await writeFile(inPath, mp3);
    await convertImpl(buildOpusArgs(inPath, outPath));
    const audio = await readFile(outPath);
    if (!audio.length) return { ok: false };
    return { ok: true, audio, mimetype: GTTS_MIMETYPE };
  } catch (err) {
    onError(err);
    return { ok: false };
  } finally {
    await cleanup();
  }
}
