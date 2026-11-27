// Voice notes: Groq Whisper transcribes what was said, ElevenLabs speaks the answer back.
// Both are optional: without a Groq key nothing is transcribed, without an ElevenLabs key
// the bot answers voice notes with text instead of audio.
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  ELEVENLABS_MODEL,
  ELEVENLABS_TIMEOUT_MS,
  ELEVENLABS_TTS_URL,
  GROQ_WHISPER_URL,
  TTS_MAX_CHARS,
  WHISPER_MODEL,
  WHISPER_TIMEOUT_MS,
} from './config.js';
import { speakGtts } from './gtts.js';
import { KOKORO_MIMETYPE, speakKokoro } from './kokoro.js';
import { redactPii } from './pii.js';
import { SUPERTONIC_MIMETYPE, speakSupertonic } from './supertonic.js';

export const ELEVENLABS_MIMETYPE = 'audio/mp4';

/**
 * Bales suara: ElevenLabs dulu (suara lebih bagus) kalau ELEVENLABS_API_KEY di-set;
 * kalau key tidak ada ATAU ElevenLabs error -> Supertonic lokal (Bahasa Indonesia);
 * kalau Supertonic tidak tersedia/gagal/lambat -> Kokoro lokal; kalau Kokoro tidak
 * tersedia/gagal/lambat -> gTTS gratis (Opus/OGG).
 * Teks di-redact PII dulu (redactPii) sebelum sampai ke backend TTS mana pun, supaya
 * nomor HP/email/OTP tidak ikut terbaca keras-keras.
 * Returns { ok: true, audio, mimetype, backend: 'elevenlabs'|'supertonic'|'kokoro'|'gtts' } atau { ok: false, configured? }.
 */
export async function speakVoice(text, { elevenlabs = speakText, supertonic = speakSupertonic, kokoro = speakKokoro, gtts = speakGtts, log = () => {} } = {}) {
  const safe = redactPii(String(text ?? ''));
  const first = await elevenlabs(safe);
  if (first.ok) return { ok: true, audio: first.audio, mimetype: ELEVENLABS_MIMETYPE, backend: 'elevenlabs' };
  if (first.configured !== false) log('ElevenLabs gagal, coba Supertonic');
  const local = supertonic ? await supertonic(safe) : { ok: false };
  if (local.ok) return { ok: true, audio: local.audio, mimetype: local.mimetype ?? SUPERTONIC_MIMETYPE, backend: 'supertonic' };
  if (local.reason) log(`Supertonic gagal (${local.reason}), coba Kokoro`);
  const koko = kokoro ? await kokoro(safe) : { ok: false };
  if (koko.ok) return { ok: true, audio: koko.audio, mimetype: koko.mimetype ?? KOKORO_MIMETYPE, backend: 'kokoro' };
  if (koko.reason) log(`Kokoro gagal (${koko.reason}), coba gTTS`);
  const fallback = await gtts(safe);
  if (fallback.ok) return { ok: true, audio: fallback.audio, mimetype: fallback.mimetype, backend: 'gtts' };
  return { ok: false, configured: first.configured };
}

/**
 * Transcribes a voice note with Groq Whisper (multipart upload).
 * Returns { ok: true, text } or { ok: false, configured? }.
 */
export async function transcribeAudio({ audio, mimetype = 'audio/ogg', apiKey = process.env.GROQ_API_KEY, model = process.env.GROQ_WHISPER_MODEL || WHISPER_MODEL, fetchImpl = globalThis.fetch, timeoutMs = WHISPER_TIMEOUT_MS, onError = () => {} } = {}) {
  const key = apiKey?.trim();
  if (!key) return { ok: false, configured: false };
  if (!Buffer.isBuffer(audio) || !audio.length) return { ok: false, configured: true };
  try {
    const form = new FormData();
    const type = String(mimetype ?? 'audio/ogg').split(';')[0].trim() || 'audio/ogg';
    form.append('file', new Blob([audio], { type }), 'voice.ogg');
    form.append('model', model);
    const res = await fetchImpl(GROQ_WHISPER_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw Object.assign(new Error(`Groq Whisper HTTP ${res.status}`), { status: res.status });
    const data = await res.json();
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    return { ok: true, text };
  } catch (err) {
    onError(err);
    return { ok: false, configured: true, busy: err.status === 429 };
  }
}

/**
 * Renders short text to speech with ElevenLabs (premade voice, MP3).
 * Returns { ok: true, audio: Buffer } or { ok: false, configured? }.
 */
export async function speakText(text, { apiKey = process.env.ELEVENLABS_API_KEY, voiceId = process.env.ELEVENLABS_VOICE_ID || DEFAULT_ELEVENLABS_VOICE_ID, model = ELEVENLABS_MODEL, fetchImpl = globalThis.fetch, timeoutMs = ELEVENLABS_TIMEOUT_MS, onError = () => {} } = {}) {
  const key = apiKey?.trim();
  if (!key) return { ok: false, configured: false };
  const short = [...String(text ?? '').trim()].slice(0, TTS_MAX_CHARS).join('');
  if (!short) return { ok: false, configured: true };
  try {
    const res = await fetchImpl(`${ELEVENLABS_TTS_URL.replace(/\/+$/, '')}/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: short, model_id: model }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw Object.assign(new Error(`ElevenLabs HTTP ${res.status}`), { status: res.status });
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new Error('ElevenLabs returned empty audio');
    return { ok: true, audio };
  } catch (err) {
    onError(err);
    return { ok: false, configured: true, busy: err.status === 429 };
  }
}
