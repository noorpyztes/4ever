// Seeing user photos: detection + the vision prompt. The actual Coarena call lives in ai.js
// (askVision) so the image is never sent anywhere except Coarena.
import { VISION_MAX_BYTES } from './config.js';

// Words that mean "look at this photo" even without a question mark or the trigger word:
// "rate dong", "nilai dong", "cakep ga", "menurut lu gimana", "ini apa".
const VISION_WORDS = [
  'rate', 'rating', 'nilai', 'nilain', 'skor', 'score',
  'ini apa', 'apa ini', 'baca', 'bacain', 'deskripsi', 'deskripsikan',
  'jelasin', 'jelaskan', 'jelaskan dong', 'ada apa', 'di gambar', 'di foto',
  'gambar ini', 'foto ini', 'gambarin', 'bagus', 'jelek', 'cakep',
  'komen', 'komentarin', 'pendapat', 'menurut',
];
const VISION_RE = new RegExp(`\\b(?:${VISION_WORDS.join('|')})\\b`, 'iu');
const RATE_RE = /\b(rate|rating|nilai|nilain|skor|score|bagus|jelek|cakep)\b/iu;

/** True when the caption asks about the attached photo (rate it, read it, describe it...). */
export function isVisionRequest(text) {
  return typeof text === 'string' && VISION_RE.test(text);
}

/** True when the caption asks for a score/opinion on the photo. */
export function isRateRequest(text) {
  return typeof text === 'string' && RATE_RE.test(text);
}

/** 'rate' when the caption asks for a score, otherwise 'ask'. */
export function visionMode(text) {
  return isRateRequest(text) ? 'rate' : 'ask';
}

const VISION_SYSTEM = `Kamu adalah Jirayut, asisten AI gaul di WhatsApp. Kamu sedang melihat sebuah foto yang dikirim user. Jawab dalam bahasa Indonesia gaul Jaksel (gue/lu), PENDEK (1-3 kalimat), langsung ke inti, jangan formal, jangan bilang "maaf". Kalau kamu tidak bisa melihat atau tidak yakin apa isi fotonya, bilang jujur "gue nggak bisa liat jelas fotonya". Jangan mengarang isi foto yang tidak kamu lihat.`;

const RATE_INSTRUCTION = `Nilai foto ini dengan skor 1-10 dan kasih komentar singkat 1-2 kalimat: apa yang bagus, apa yang kurang. Jujur tapi bercanda, gaya gaul. Format: skor dulu (misal "8/10"), lalu komentarnya.`;

const ASK_INSTRUCTION = `Jawab pertanyaan user tentang foto ini dari apa yang benar-benar terlihat di fotonya.`;

/**
 * OpenAI-compatible messages for a vision call: system + one user turn with the
 * question text and the photo as a base64 data URL.
 */
export function buildVisionMessages({ question, imageBase64, mimetype = 'image/jpeg', mode = 'ask' }) {
  const instruction = mode === 'rate' ? RATE_INSTRUCTION : ASK_INSTRUCTION;
  return [
    { role: 'system', content: `${VISION_SYSTEM}\n\n${instruction}` },
    {
      role: 'user',
      content: [
        { type: 'text', text: (question || '').trim() || 'Deskripsikan foto ini secara singkat.' },
        { type: 'image_url', image_url: { url: `data:${mimetype};base64,${imageBase64}` } },
      ],
    },
  ];
}

/** True when the downloaded photo fits the vision size limit. */
export function visionSizeOk(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 0 && buffer.length <= VISION_MAX_BYTES;
}
