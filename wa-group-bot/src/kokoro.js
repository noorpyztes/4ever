// Kokoro TTS lokal gratis (tanpa key, tanpa server luar): opsi TTS kedua untuk bales
// voice note. Urutan: ElevenLabs (key) -> Kokoro lokal -> gTTS (lihat src/voice.js).
// Model ONNX q8 (~89MB) di-download sekali dari HuggingFace ke kokoro-cache/ di repo
// (git-ignored, bukan di node_modules — biar tidak kehapus tiap npm ci), lalu dipakai
// offline; file voice di-fetch sekali per proses lalu di-cache di memori.
// LAMBAT di CPU kecil: ~5 detik render per 1 detik audio di VM ini (VM 1,5 CPU: load
// pertama ~40 detik + download 89MB, load hangat ~5 detik, generate 8 detik audio
// ~36 detik, RSS puncak ~530MB). Karena itu ada timeout + busy-guard: kalau load atau
// generate kelamaan, atau sudah ada render lain yang jalan, langsung jatuh ke gTTS
// (balasan teks kalau gTTS juga gagal). Matikan total lewat env KOKORO_ENABLED=0.
// Kokoro TIDAK punya voice Bahasa Indonesia: semua voice en-us/en-gb, teks Indonesia
// dibaca dengan fonem Inggris — bisa dimengerti tapi aksennya Inggris.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KOKORO_DTYPE,
  KOKORO_LOAD_TIMEOUT_MS,
  KOKORO_MODEL,
  KOKORO_TIMEOUT_MS,
  KOKORO_VOICE,
  TTS_MAX_CHARS,
} from './config.js';
import { buildOpusArgs } from './gtts.js';
import { runFfmpeg } from './video.js';

export const KOKORO_MIMETYPE = 'audio/ogg; codecs=opus';

// Loader di-cache per fungsi loader (WeakMap): model di-load sekali per proses; kalau
// load gagal, promise yang gagal ikut ter-cache — tidak ada retry storm, restart yang
// mencoba lagi (gTTS menutup semua balasan sementara itu).
const loadPromises = new WeakMap();
const busyLoaders = new WeakSet();

/** Cache model di repo (kokoro-cache/, git-ignored), bukan di node_modules. */
export function defaultKokoroCacheDir() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'kokoro-cache');
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms);
  });
  return Promise.race([
    promise.then(
      (value) => { clearTimeout(timer); return value; },
      (err) => { clearTimeout(timer); throw err; },
    ),
    timeout,
  ]);
}

/**
 * Load model Kokoro (lazy, dynamic import — paket kokoro-js hanya dibutuhkan kalau
 * jalur ini dipakai). `cacheDir` bisa di-override lewat env KOKORO_CACHE_DIR.
 * Returns KokoroTTS instance ({ generate(text, { voice }) -> RawAudio }).
 */
export async function defaultLoadKokoro({ model = KOKORO_MODEL, dtype = KOKORO_DTYPE, cacheDir = process.env.KOKORO_CACHE_DIR || defaultKokoroCacheDir() } = {}) {
  const { env } = await import('@huggingface/transformers');
  if (cacheDir) env.cacheDir = cacheDir;
  const { KokoroTTS } = await import('kokoro-js');
  return KokoroTTS.from_pretrained(model, { dtype });
}

function kokoroDisabled() {
  return ['0', 'false', 'no', 'off'].includes(String(process.env.KOKORO_ENABLED ?? '1').trim().toLowerCase());
}

/**
 * Teks -> voice note Opus/OGG via Kokoro lokal.
 * Returns { ok: true, audio, mimetype } atau { ok: false, reason? }.
 * `loader` default-nya load model asli; di tes bisa di-mock. `convertImpl` default-nya
 * ffmpeg asli (WAV 24kHz -> Opus/OGG, sama seperti gTTS).
 */
export async function speakKokoro(text, {
  loader = defaultLoadKokoro,
  convertImpl = runFfmpeg,
  workDir = tmpdir(),
  voice = process.env.KOKORO_VOICE || KOKORO_VOICE,
  timeoutMs = KOKORO_TIMEOUT_MS,
  loadTimeoutMs = KOKORO_LOAD_TIMEOUT_MS,
  onError = () => {},
} = {}) {
  if (kokoroDisabled()) return { ok: false, reason: 'disabled' };
  const clean = String(text ?? '').trim();
  if (!clean) return { ok: false };
  const short = [...clean].slice(0, TTS_MAX_CHARS).join('');
  if (busyLoaders.has(loader)) return { ok: false, reason: 'busy' };
  try {
    if (!loadPromises.has(loader)) {
      // Promise load di-cache apa adanya; onError hanya dipanggil sekali di catch luar.
      loadPromises.set(loader, loader({ onError }));
    }
    const tts = await withTimeout(loadPromises.get(loader), loadTimeoutMs, 'Kokoro load');
    if (busyLoaders.has(loader)) return { ok: false, reason: 'busy' };
    busyLoaders.add(loader);
    try {
      const audio = await withTimeout(tts.generate(short, { voice }), timeoutMs, 'Kokoro generate');
      const dir = await mkdtemp(join(workDir, 'jirayut-kokoro-'));
      const cleanup = () => rm(dir, { recursive: true, force: true });
      try {
        const inPath = join(dir, 'in.wav');
        const outPath = join(dir, 'out.ogg');
        await audio.save(inPath);
        await convertImpl(buildOpusArgs(inPath, outPath));
        const out = await readFile(outPath);
        if (!out.length) return { ok: false };
        return { ok: true, audio: out, mimetype: KOKORO_MIMETYPE };
      } finally {
        await cleanup();
      }
    } finally {
      busyLoaders.delete(loader);
    }
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}
