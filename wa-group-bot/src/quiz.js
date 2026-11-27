// Kuis grup (#35): satu soal per grup, jawaban benar +10 poin, skor per user di file JSON.
// Bank soal tetap (gampang dirawat, tanpa panggil AI tiap soal).
import { JsonStore } from './store.js';

export const QUIZ_POINTS = 10;

export const QUIZ_BANK = [
  { q: 'Ibukota Indonesia?', a: ['jakarta'] },
  { q: '2 + 2 x 3 = ?', a: ['8', 'delapan'] },
  { q: 'Hewan yang disebut "raja hutan"?', a: ['singa'] },
  { q: 'Warna bendera Indonesia?', a: ['merah putih', 'merah-putih', 'merah dan putih'] },
  { q: 'Planet terdekat dengan matahari?', a: ['merkurius', 'mercury'] },
  { q: 'Berapa jumlah pemain sepak bola dalam satu tim di lapangan?', a: ['11', 'sebelas'] },
  { q: 'Lagu "Indonesia Raya" diciptakan oleh siapa?', a: ['wage rudolf supratman', 'w r supratman', 'supratman'] },
  { q: 'Air mendidih pada suhu berapa derajat Celsius?', a: ['100', 'seratus'] },
  { q: 'Hewan apa yang bisa terbang tapi bukan burung?', a: ['kelelawar', 'kalong'] },
  { q: 'Bahasa resmi negara Brazil?', a: ['portugis', 'portuguese'] },
  { q: 'Berapa sisi yang dimiliki segitiga?', a: ['3', 'tiga'] },
  { q: 'Siapa presiden pertama Indonesia?', a: ['soekarno', 'sukarno', 'bung karno'] },
  { q: 'Benda apa yang makin diambil makin besar lubangnya?', a: ['lubang'] },
  { q: 'Apa yang selalu naik tapi tidak pernah turun?', a: ['umur', 'usia'] },
  { q: 'Hewan tercepat di darat?', a: ['cheetah'] },
  { q: 'Ibukota Jawa Barat?', a: ['bandung'] },
  { q: 'Berapa jam dalam sehari?', a: ['24', 'dua puluh empat', 'dua puluh 4'] },
  { q: 'Apa kepanjangan dari "WA"?', a: ['whatsapp'] },
];

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const isAnswer = (text, answers) => answers.some((a) => norm(text) === norm(a));

export const isQuizStart = (text) => typeof text === 'string'
  && /\b(?:kuis|tebak-tebakan|tebak\s+tebakan|main\s+tebak)\b/iu.test(text.trim());
export const isQuizStop = (text) => typeof text === 'string'
  && /\bstop\s+kuis\b/iu.test(text.trim());
export const isQuizScore = (text) => typeof text === 'string'
  // Hanya permintaan skor kuisnya saja ("skor", "skor kuis", "skor dong"): "skor persib"
  // itu pertanyaan skor bola, bukan skor kuis — jadi jangan dimakan cabang ini.
  && /^(?:skor|papan\s+skor|score|leaderboard)\b(?:\s+(?:kuis|dong|donk|ya|yut|jirayut|tolong|please|pls|bang|kak|gan))*\s*[.!?]*$/iu.test(text.trim());
export const isQuizReset = (text) => typeof text === 'string'
  && /\b(?:reset|hapus)\s+skor\b/iu.test(text.trim());

/** Satu kuis aktif per grup; skor tahan restart (JsonStore). */
export class QuizManager {
  constructor({ store = new JsonStore(), bank = QUIZ_BANK, random = Math.random, log = () => {} } = {}) {
    this.store = store;
    this.bank = bank;
    this.random = random;
    this.log = log;
    this.active = new Map(); // chatJid -> { index, question, answeredBy: Set }
    this.scores = store.read() ?? {};
    if (typeof this.scores !== 'object' || Array.isArray(this.scores)) this.scores = {};
  }

  isActive(chatJid) {
    return this.active.has(chatJid);
  }

  /** Mulai soal baru. Returns { ok, question } atau { ok: false, reason: 'active' }. */
  start(chatJid) {
    if (this.active.has(chatJid)) return { ok: false, reason: 'active' };
    const index = Math.floor(this.random() * this.bank.length);
    const question = this.bank[index];
    this.active.set(chatJid, { index, question, answeredBy: new Set() });
    return { ok: true, question: question.q };
  }

  /** Jawaban user. Returns { ok, correct, points, alreadyAnswered }. */
  answer(chatJid, userKey, text) {
    const game = this.active.get(chatJid);
    if (!game) return { ok: false };
    if (game.answeredBy.has(userKey)) return { ok: true, correct: false, alreadyAnswered: true };
    if (!isAnswer(text, game.question.a)) return { ok: true, correct: false, points: 0 };
    game.answeredBy.add(userKey);
    const chat = this.scores[chatJid] ?? {};
    chat[userKey] = (chat[userKey] ?? 0) + QUIZ_POINTS;
    this.scores[chatJid] = chat;
    this.store.save(this.scores);
    return { ok: true, correct: true, points: QUIZ_POINTS, total: chat[userKey] };
  }

  /** Soal selesai: hapus kuis aktif, kembalikan soalnya. */
  finish(chatJid) {
    const game = this.active.get(chatJid);
    this.active.delete(chatJid);
    return game?.question ?? null;
  }

  stop(chatJid) {
    return this.active.delete(chatJid);
  }

  /** Papan skor grup, urut tertinggi dulu. Returns [{ user, points }]. */
  scoresOf(chatJid) {
    const chat = this.scores[chatJid] ?? {};
    return Object.entries(chat)
      .map(([user, points]) => ({ user, points }))
      .sort((a, b) => b.points - a.points);
  }

  scoreText(chatJid) {
    const rows = this.scoresOf(chatJid);
    if (!rows.length) return null;
    const lines = rows.slice(0, 10).map((r, i) => `${i + 1}. ${r.user} — ${r.points} poin`);
    return ['🏆 *Papan Skor Kuis*', '', ...lines].join('\n');
  }

  /** Hapus semua skor grup ini. */
  clearScores(chatJid) {
    delete this.scores[chatJid];
    this.store.save(this.scores);
  }
}
