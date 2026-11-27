// RAG lokal KECIL (#6 galian): basis pengetahuan dari harga Token Muse AI + info bot saja
// (bukan seluruh katalog lagu). Pencocokan kata ala BM25, tanpa embedding, tanpa server vector.
// Pertanyaan soal itu dijawab dari data — bukan dari ingatan model. Harga dibaca dari
// TOKEN_PRICES di config.js (satu sumber kebenaran, sama dengan !token).
import { TOKEN_PRICES } from './config.js';

const tokenPriceLines = TOKEN_PRICES.map((p) => `• ${p.amount} — Rp${p.price.toLocaleString('id-ID')}`).join('\n');
const TOKEN_ANSWER = [
  '💎 *Harga Token Muse AI*',
  '',
  tokenPriceLines,
  '',
  'Beli di sini: https://wa.me/6283895952782',
].join('\n');

// term: [kata/frasa, bobot]. Frasa berbobot 2, kata tunggal 1.
const ENTRIES = [
  {
    id: 'token',
    terms: [['harga token', 2], ['token muse', 2], ['beli token', 2], ['token', 1], ['1b', 1], ['5b', 1], ['15b', 1], ['31b', 1]],
    answer: TOKEN_ANSWER,
  },
  {
    id: 'bot',
    terms: [['fitur bot', 2], ['cara pakai', 2], ['apa aja yang bisa', 2], ['command', 1], ['fitur', 1], ['menu', 1]],
    answer: 'Gue Jirayut, bot-nya Afis 😎 Bisa jawab pertanyaan, hitung, cek cuaca, cari di web, bikin video/gambar AI, download video, liat foto, bikin stiker, kuis, pengingat, sama ringkas obrolan. Ketik *!menu* buat daftar lengkapnya!',
  },
  {
    id: 'promo',
    terms: [['channel promo', 2], ['promo shopee', 2], ['promo', 1], ['shopee', 1], ['diskon', 1]],
    answer: '🛍️ *Promo Shopee*\n\nJoin channel promo: https://whatsapp.com/channel/0029VbE8Q4cIt5roX8IeBu0g\nWebsite: https://4ever.ai.id',
  },
  {
    id: 'musik',
    terms: [['musik gratis', 2], ['dengerin lagu', 2], ['musik', 1], ['lagu', 1]],
    answer: '🎵 Musik gratis di https://4ever.ai.id/musik.html',
  },
  {
    id: 'owner',
    terms: [['siapa yang buat', 2], ['yang bikin', 2], ['pembuat', 2], ['owner', 1], ['yang buat', 1]],
    answer: 'Gue dibuat untuk Afis (Muhammad Nur Afis Siswanto) 😎',
  },
];

const norm = (s) => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()} `;

/** Cari entri paling cocok. Returns { id, answer, score } atau null (skor < 2 = terlalu lemah). */
export function searchKnowledge(query) {
  if (typeof query !== 'string' || !query.trim()) return null;
  const q = norm(query);
  let best = null;
  for (const entry of ENTRIES) {
    let score = 0;
    for (const [term, weight] of entry.terms) {
      const t = term.toLowerCase();
      // q dipadding spasi di kedua ujung, jadi ` ${t} ` cocok di mana saja (termasuk ujung).
      if (t.includes(' ')) {
        if (q.includes(` ${t} `)) score += weight;
      } else if (new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q)) {
        score += weight;
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { id: entry.id, answer: entry.answer, score };
  }
  return best && best.score >= 2 ? best : null;
}
