// Supertonic 3 TTS lokal gratis (tanpa key, tanpa server luar): opsi TTS untuk bales
// voice note — SUARA BAHASA INDONESIA (Kokoro tidak punya voice Indonesia, semua
// voice-nya en-us/en-gb). Urutan: ElevenLabs (key) -> Supertonic lokal (id) ->
// Kokoro lokal -> gTTS (lihat src/voice.js).
// Model ONNX ~400MB di-download sekali dari HuggingFace ke supertonic-cache/
// (git-ignored) lalu dipakai offline; render via Python SDK (child_process, satu
// proses per render — model di-load tiap render, jadi ada biaya load ONNX tiap
// balasan; render sendiri cepat di CPU). Kalau Python/SDK/model tidak ada, langsung
// { ok: false } tanpa crash — rantai jatuh ke Kokoro/gTTS. Matikan total lewat env
// SUPERTONIC_ENABLED=0.
// Lisensi model OpenRAIL-M: pemakaian komersial diizinkan (termasuk hosting sebagai
// layanan); larangan utamanya: jangan pakai untuk hal ilegal, merugikan anak di bawah
// umur, menyebar info palsu/PII yang merugikan, meniru orang tanpa izin, atau tanpa
// menyebut bahwa kontennya hasil mesin. Bot ini sudah mengenalkan diri sebagai bot AI,
// jadi syarat penyebutan itu terpenuhi.
import { access, constants, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import {
  SUPERTONIC_LANG,
  SUPERTONIC_TIMEOUT_MS,
  SUPERTONIC_VOICE,
  TTS_MAX_CHARS,
} from './config.js';
import { buildOpusArgs } from './gtts.js';
import { runFfmpeg } from './video.js';

export const SUPERTONIC_MIMETYPE = 'audio/ogg; codecs=opus';

// Runner di-cache per fungsi runner (WeakSet): satu render Supertonic dalam satu waktu;
// render kedua langsung { ok: false, reason: 'busy' } (jatuh ke Kokoro/gTTS).
const busyRunners = new WeakSet();

/** Cache model di repo (supertonic-cache/, git-ignored), bukan di node_modules. */
export function defaultSupertonicCacheDir() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'supertonic-cache');
}

/** Helper Python render (scripts/supertonic-tts.py), path relatif repo. */
export function defaultSupertonicScript() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'supertonic-tts.py');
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
 * Python mana yang dipakai: <repo>/.venv-supertonic/bin/python kalau ada (dibuat saat
 * deploy: `python3 -m venv .venv-supertonic && .venv-supertonic/bin/pip install
 * supertonic`), kalau tidak ada pakai `python3` dari PATH (dengan asumsi paket
 * `supertonic` terinstall di situ). Override lewat env SUPERTONIC_PYTHON.
 * Returns path string.
 */
export async function resolvePython({ venvDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.venv-supertonic') } = {}) {
  const override = process.env.SUPERTONIC_PYTHON?.trim();
  if (override) return override;
  const venvPython = join(venvDir, 'bin', 'python');
  try {
    await access(venvPython, constants.X_OK);
    return venvPython;
  } catch {
    return 'python3';
  }
}

/**
 * Satu render Supertonic via helper Python: spawn python <script> --model-dir ...
 * --voice ... --lang ... --out <wav>, teks lewat stdin. Helper menulis WAV ke outPath
 * dan satu baris JSON ke stdout. Returns { ok: true, durationS? } atau throw.
 * PENTING: stdin ditulis manual (spawn + stdin.write/end) — opsi `input` execFile
 * MACET di VM ini (child tidak pernah selesai, dibuktikan 25 Nov 2026).
 */
export async function defaultRunSupertonic({ python, script, modelDir, voice, lang, text, outPath, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(
      python,
      [script, '--model-dir', modelDir, '--voice', voice, '--lang', lang, '--out', outPath],
      { timeout: timeoutMs },
    );
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`Supertonic render gagal: timeout ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const detail = stderr.trim().split('\n').slice(-2).join(' ') || `exit ${code}`;
        reject(new Error(`Supertonic render gagal: ${detail}`));
        return;
      }
      try {
        const info = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        resolve({ ok: true, durationS: info.duration_s ?? null });
      } catch {
        resolve({ ok: true, durationS: null });
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.write(text);
    child.stdin.end();
  });
}

function supertonicDisabled() {
  return ['0', 'false', 'no', 'off'].includes(String(process.env.SUPERTONIC_ENABLED ?? '1').trim().toLowerCase());
}

/**
 * Teks -> voice note Opus/OGG via Supertonic 3 lokal (Bahasa Indonesia).
 * Returns { ok: true, audio, mimetype } atau { ok: false, reason? }.
 * `runImpl` default-nya spawn helper Python asli; di tes bisa di-mock. `convertImpl`
 * default-nya ffmpeg asli (WAV -> Opus/OGG, sama seperti Kokoro/gTTS).
 */
export async function speakSupertonic(text, {
  runImpl = defaultRunSupertonic,
  convertImpl = runFfmpeg,
  workDir = tmpdir(),
  python = null,
  script = defaultSupertonicScript(),
  modelDir = process.env.SUPERTONIC_MODEL_DIR || defaultSupertonicCacheDir(),
  voice = process.env.SUPERTONIC_VOICE || SUPERTONIC_VOICE,
  lang = process.env.SUPERTONIC_LANG || SUPERTONIC_LANG,
  timeoutMs = SUPERTONIC_TIMEOUT_MS,
  onError = () => {},
} = {}) {
  if (supertonicDisabled()) return { ok: false, reason: 'disabled' };
  const clean = String(text ?? '').trim();
  if (!clean) return { ok: false };
  const short = [...clean].slice(0, TTS_MAX_CHARS).join('');
  if (busyRunners.has(runImpl)) return { ok: false, reason: 'busy' };
  try {
    const pythonBin = python ?? (await resolvePython());
    busyRunners.add(runImpl);
    try {
      const dir = await mkdtemp(join(workDir, 'jirayut-supertonic-'));
      const cleanup = () => rm(dir, { recursive: true, force: true });
      try {
        const wavPath = join(dir, 'in.wav');
        const outPath = join(dir, 'out.ogg');
        await withTimeout(
          runImpl({ python: pythonBin, script, modelDir, voice, lang, text: short, outPath: wavPath, timeoutMs }),
          timeoutMs,
          'Supertonic render',
        );
        await convertImpl(buildOpusArgs(wavPath, outPath));
        const out = await readFile(outPath);
        if (!out.length) return { ok: false };
        return { ok: true, audio: out, mimetype: SUPERTONIC_MIMETYPE };
      } finally {
        await cleanup();
      }
    } finally {
      busyRunners.delete(runImpl);
    }
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}
