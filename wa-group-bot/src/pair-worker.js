/* wa-pair — Cloudflare Worker untuk pairing bot WhatsApp lewat web (4ever.ai.id/wa-pair.html)
 *
 * Bot di VPS tidak punya port publik, jadi bot yang POLLING keluar ke Worker ini:
 *   POST /wa-pair/request      {number, key}  halaman minta kode (key = PAIR_KEY) -> {id}
 *   GET  /wa-pair/status?id=   halaman cek hasil -> {status: pending|working|code|error|expired|linked|unknown, ...}
 *   GET  /wa-pair/bot/next     bot (Bearer BOT_SECRET) ambil permintaan pending -> {id, number} | {}
 *   POST /wa-pair/bot/result   bot (Bearer BOT_SECRET) kirim hasil {id, status, code?, expiresIn?, message?}
 *
 * Aturan: satu permintaan pending dalam satu waktu, jarak minimal 2 menit antar permintaan, nomor yang sama
 * maks 1x per 5 menit. Nomor hanya ada di KV sampai bot mengambilnya (lalu dihapus); hasil kode tidak memuat nomor.
 * Binding (lihat pair-worker.wrangler.toml):
 *   PAIR_KV      KV namespace
 *   PAIR_KEY     secret: kunci akses yang diketik di halaman (wajib; tanpa ini siapa pun bisa menautkan bot ke akunnya)
 *   BOT_SECRET   secret: sama dengan WA_PAIR_SECRET di .env bot
 *   PAIR_LIMIT   Rate Limiting per IP untuk POST /request (batasi tebak kunci akses)
 *   STATUS_LIMIT Rate Limiting per IP untuk GET /status (jaga kuota baca KV)
 */
const ALLOWED_ORIGIN = 'https://4ever.ai.id';
const GAP_MS = 2 * 60 * 1000;
const NUMBER_GAP_SEC = 5 * 60;
const PENDING_TTL_SEC = 5 * 60;
const RESULT_TTL_SEC = 10 * 60;
const BOT_ONLINE_MS = 5 * 60 * 1000;
/* KV gratis = 1000 write/hari: tanda "bot online" ditulis paling sering tiap 2 menit */
const BOT_SEEN_WRITE_MS = 2 * 60 * 1000;
const ID_RE = /^[a-f0-9]{32}$/;
const RESULT_STATUSES = new Set(['code', 'error', 'expired', 'linked']);

function cors(req) {
  const h = new Headers({ 'Vary': 'Origin', 'Cache-Control': 'no-store' });
  if (req.headers.get('Origin') === ALLOWED_ORIGIN) {
    h.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
    h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function json(req, data, status = 200) {
  const h = cors(req);
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status, headers: h });
}

/* "0812-3456-7890" / "+62 812..." -> "6281234567890"; '' kalau bukan nomor */
export function normalizeNumber(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.startsWith('0')) d = '62' + d.slice(1);
  return d.length >= 10 && d.length <= 15 ? d : '';
}

async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* bandingkan lewat hash supaya waktu banding tidak bergantung isi rahasia */
async function sameSecret(given, expected) {
  if (!expected || !given) return false;
  return (await sha256(given)) === (await sha256(expected));
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function readJson(req) {
  try {
    const t = await req.text();
    return t.length > 2000 ? null : JSON.parse(t);
  } catch {
    return null;
  }
}

async function getJson(env, key) {
  const v = await env.PAIR_KV.get(key);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

/* binding Rate Limiting opsional; tanpa binding tidak dibatasi */
async function limited(req, limiter) {
  if (!limiter) return false;
  const { success } = await limiter.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
  return !success;
}

/* halaman ada di 4ever.ai.id (beda origin), jadi browser selalu kirim Origin itu; request dari situs lain /
   tag <img> ditolak sebelum memakai kuota rate-limit IP pengunjung */
const fromPage = (req) => req.headers.get('Origin') === ALLOWED_ORIGIN;

async function handleRequest(req, env, now) {
  if (!fromPage(req)) return json(req, { error: 'forbidden' }, 403);
  if (!env.PAIR_KEY || !env.BOT_SECRET) return json(req, { error: 'Pairing web belum dikonfigurasi.' }, 503);
  if (await limited(req, env.PAIR_LIMIT)) return json(req, { error: 'Terlalu banyak percobaan. Tunggu 1 menit.' }, 429);
  const body = await readJson(req);
  if (!body || !(await sameSecret(body.key, env.PAIR_KEY))) return json(req, { error: 'Kunci akses salah.' }, 403);
  const number = normalizeNumber(body.number);
  if (!number) return json(req, { error: 'Nomor tidak valid. Pakai format 628xxxxxxxxxx.' }, 400);

  const seen = Number(await env.PAIR_KV.get('bot-seen')) || 0;
  if (now - seen > BOT_ONLINE_MS) return json(req, { error: 'Bot sedang tidak menunggu pairing (offline atau sudah tertaut).' }, 409);
  if (await env.PAIR_KV.get('req')) return json(req, { error: 'Masih ada permintaan kode yang diproses. Tunggu sebentar.' }, 409);
  const last = Number(await env.PAIR_KV.get('last')) || 0;
  if (now - last < GAP_MS) {
    const retryAfter = Math.ceil((GAP_MS - (now - last)) / 1000);
    return json(req, { error: `Tunggu ${retryAfter} detik lagi (jarak minimal 2 menit antar kode).`, retryAfter }, 429);
  }
  const numKey = 'num:' + (await sha256(number));
  if (await env.PAIR_KV.get(numKey)) return json(req, { error: 'Nomor ini baru saja minta kode. Coba lagi 5 menit lagi.' }, 429);

  const id = newId();
  await env.PAIR_KV.put('req', JSON.stringify({ id, number, numKey, status: 'pending', createdAt: now }), { expirationTtl: PENDING_TTL_SEC });
  await env.PAIR_KV.put('last', String(now), { expirationTtl: 120 });
  await env.PAIR_KV.put(numKey, '1', { expirationTtl: NUMBER_GAP_SEC });
  return json(req, { id });
}

async function handleStatus(req, env, url) {
  const id = url.searchParams.get('id') || '';
  if (!fromPage(req)) return json(req, { error: 'forbidden' }, 403);
  if (!ID_RE.test(id)) return json(req, { error: 'id tidak valid' }, 400);
  if (await limited(req, env.STATUS_LIMIT)) return json(req, { error: 'Terlalu sering. Tunggu sebentar.' }, 429);
  const res = await getJson(env, 'res:' + id);
  if (res) return json(req, res);
  const pending = await getJson(env, 'req');
  if (pending && pending.id === id) return json(req, { status: pending.status });
  return json(req, { status: 'unknown' });
}

async function botAuthorized(req, env) {
  const auth = req.headers.get('Authorization') || '';
  return auth.startsWith('Bearer ') && sameSecret(auth.slice(7), env.BOT_SECRET);
}

async function handleBotNext(req, env, now) {
  const seen = Number(await env.PAIR_KV.get('bot-seen')) || 0;
  if (now - seen > BOT_SEEN_WRITE_MS) await env.PAIR_KV.put('bot-seen', String(now), { expirationTtl: 600 });
  const pending = await getJson(env, 'req');
  if (!pending || pending.status !== 'pending' || !pending.number) return json(req, {});
  /* nomor dihapus dari KV begitu bot mengambilnya */
  await env.PAIR_KV.put('req', JSON.stringify({ id: pending.id, numKey: pending.numKey, status: 'working', createdAt: pending.createdAt }), { expirationTtl: PENDING_TTL_SEC });
  return json(req, { id: pending.id, number: pending.number });
}

async function handleBotResult(req, env, now) {
  const body = await readJson(req);
  if (!body || !ID_RE.test(String(body.id)) || !RESULT_STATUSES.has(body.status)) return json(req, { error: 'body tidak valid' }, 400);
  const res = { status: body.status };
  if (body.status === 'code') {
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) return json(req, { error: 'kode tidak valid' }, 400);
    res.code = `${code.slice(0, 4)}-${code.slice(4)}`;
    res.expiresAt = now + Math.min(300, Math.max(30, Number(body.expiresIn) || 150)) * 1000;
  }
  if (body.message) res.message = String(body.message).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
  await env.PAIR_KV.put('res:' + body.id, JSON.stringify(res), { expirationTtl: RESULT_TTL_SEC });
  const pending = await getJson(env, 'req');
  if (pending && pending.id === body.id) {
    await env.PAIR_KV.delete('req');
    /* bot menolak sebelum menghubungi WhatsApp (mis. jeda bot belum habis): jangan bebani jeda Worker */
    if (body.status === 'error' && body.attempted === false) {
      await env.PAIR_KV.delete('last');
      if (pending.numKey) await env.PAIR_KV.delete(pending.numKey);
    }
  }
  return json(req, { ok: true });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/wa-pair/, '') || '/';
    const now = Date.now();
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (req.method === 'POST' && path === '/request') return handleRequest(req, env, now);
    if (req.method === 'GET' && path === '/status') return handleStatus(req, env, url);
    if (path === '/bot/next' || path === '/bot/result') {
      if (!(await botAuthorized(req, env))) return json(req, { error: 'unauthorized' }, 401);
      if (req.method === 'GET' && path === '/bot/next') return handleBotNext(req, env, now);
      if (req.method === 'POST' && path === '/bot/result') return handleBotResult(req, env, now);
    }
    return json(req, { error: 'not found' }, 404);
  },
};
