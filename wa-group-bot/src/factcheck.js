// Cek fakta / anti-hoax (#31): pencarian web + AI menilai klaim:
// BENAR / HOAX / BELUM TERVERIFIKASI + alasan singkat + sumber. Kalau tidak bisa
// diverifikasi, jawab jujur "belum bisa dipastikan" — jangan nebak.
import { FACTCHECK_ERROR_REPLY, FACTCHECK_NO_CLAIM_REPLY } from './config.js';
import { chat } from './ai.js';
import { truncate } from './logic.js';
import { redactPii } from './pii.js';
import { webSearch } from './search.js';

const TRIGGER_RE = /^(?:tolong\s+)?(?:cek\s+fakta|cek\s+ini|bener\s*g[ae]\s*sih|beneran\s*g[ae]\s*sih?|hoax\s*g[ae]\s*sih?|fakta\s*atau\s*hoax|ini\s*hoax\s*g[ae])\b/iu;
const CLAIM_WORDS = /^(?:cek\s+fakta|cek\s+ini|bener\s*g[ae]\s*sih|beneran\s*g[ae]\s*sih?|hoax\s*g[ae]\s*sih?|fakta\s*atau\s*hoax|ini\s*hoax\s*g[ae])\s*/iu;

export function isFactCheckRequest(text) {
  return typeof text === 'string' && TRIGGER_RE.test(text.trim());
}

/** Klaim dari teks pesan (sesudah trigger) atau dari pesan yang di-quote. */
export function parseFactCheck(text, quotedText = '') {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!TRIGGER_RE.test(s)) return null;
  const claim = s.replace(CLAIM_WORDS, '').trim().replace(/^[:\-–—]\s*/, '');
  if (claim) return { claim };
  const q = String(quotedText ?? '').trim();
  return q ? { claim: q } : null;
}

const FACTCHECK_SYSTEM = `Kamu pemeriksa fakta. Nilai klaim di bawah pakai hasil pencarian yang diberikan.
Jawab dengan format ini (bahasa Indonesia gaul, singkat):
- Baris pertama: verdict, SALAH SATU dari: ✅ BENAR / ❌ HOAX / ⚠️ BELUM TERVERIFIKASI
- Baris berikutnya: alasan singkat (1-2 kalimat) + sumbernya kalau ada di hasil pencarian.
Aturan: kalau hasil pencarian tidak cukup untuk memutuskan, verdict-nya BELUM TERVERIFIKASI dan bilang jujur belum bisa dipastikan. Jangan nebak, jangan mengarang sumber. Kalau tidak ada hasil pencarian sama sekali, verdict-nya BELUM TERVERIFIKASI.`;

/** Menilai satu klaim. Returns { ok, text } (text = balasan siap kirim). */
export async function factCheck(claim, { search = webSearch, chatImpl = chat, log = () => {} } = {}) {
  const c = redactPii(String(claim ?? '').trim()); // PII guard: klaim di-redact sebelum search + AI
  if (!c) return { ok: false, text: FACTCHECK_NO_CLAIM_REPLY };
  try {
    const found = await search(c, { onError: (err) => log(`cek-fakta cari: ${err.message}`) });
    const context = found.ok ? found.context : '';
    const messages = [
      { role: 'system', content: FACTCHECK_SYSTEM },
      { role: 'user', content: context
        ? `Klaim: ${c}\n\nHasil pencarian:\n${context}`
        : `Klaim: ${c}\n\n(Tidak ada hasil pencarian.)` },
    ];
    const result = await chatImpl(messages, { temperature: 0.3, timeoutMs: 15_000 });
    if (!result.ok) return { ok: false, text: FACTCHECK_ERROR_REPLY };
    return { ok: true, text: truncate(result.text, 1500) };
  } catch (err) {
    log(`cek-fakta error: ${err.message}`);
    return { ok: false, text: FACTCHECK_ERROR_REPLY };
  }
}
