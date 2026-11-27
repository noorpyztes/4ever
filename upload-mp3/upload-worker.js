/* upload-mp3 — Cloudflare Worker untuk lagu MP3 yang di-upload ke 4ever.ai.id
 *
 *   POST /upload        multipart: file (MP3, maks 15 MB), title, artist, duration (opsional, detik)
 *   GET  /list          isi uploads-index.json (+ url file absolut), [] kalau kosong
 *   GET  /upload-list   alias /list
 *   GET  /file/<key>    file MP3 dari R2 (audio/mpeg, mendukung Range untuk seek)
 *
 * Upload terbuka untuk umum; halaman upload-mp3.html tidak ditautkan dari mana pun.
 * Binding (lihat wrangler.toml / README.md):
 *   MUSIK         R2 bucket "musik-uploads"
 *   UPLOAD_LIMIT  Rate Limiting per IP (POST /upload)
 */
const ALLOWED_ORIGIN = 'https://4ever.ai.id';
const INDEX_KEY = 'uploads-index.json';
const MAX_BYTES = 15 * 1024 * 1024;
/* batas total semua upload; R2 gratis 10 GB, sisakan ruang */
const MAX_TOTAL_BYTES = 9 * 1024 * 1024 * 1024;
const KEY_RE = /^[a-z0-9-]{1,90}-\d{13}(-[a-f0-9]{8})?\.mp3$/;

function cors(req) {
  const h = new Headers({ 'Vary': 'Origin' });
  if (req.headers.get('Origin') === ALLOWED_ORIGIN) {
    h.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
    h.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type, Range');
    h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function json(req, data, status = 200, extra = {}) {
  const h = cors(req);
  h.set('Content-Type', 'application/json; charset=utf-8');
  for (const k in extra) h.set(k, extra[k]);
  return new Response(JSON.stringify(data), { status, headers: h });
}

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function slug(s) {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '') || 'lagu';
}

/* MP3 valid: diawali tag ID3 atau frame sync MPEG audio */
function looksLikeMp3(b) {
  if (b.length < 3) return false;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true; /* "ID3" */
  return b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
}

/* index hilang = katalog kosong; index rusak (JSON salah / bukan array)
   = bad, supaya upload ditolak dan index lama tidak tertimpa */
async function readIndex(env) {
  const obj = await env.MUSIK.get(INDEX_KEY);
  if (!obj) return { list: [], etag: null, bad: false };
  try {
    const list = JSON.parse(await obj.text());
    if (Array.isArray(list)) return { list, etag: obj.etag, bad: false };
  } catch (e) {}
  return { list: [], etag: obj.etag, bad: true };
}

const usedBytes = list => list.reduce((n, s) => n + (+(s && s.size) || 0), 0);

/* tambah satu lagu ke index (cek kuota lagi dari snapshot yang sama); put bersyarat supaya dua upload bersamaan
   tidak saling menimpa: etag harus sama, atau index belum ada sama sekali
   (If-None-Match: *). Kalau kalah balapan, baca ulang lalu coba lagi. */
async function addToIndex(env, song) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { list, etag, bad } = await readIndex(env);
    if (bad) return 'bad';
    if (usedBytes(list) + song.size > MAX_TOTAL_BYTES) return 'full';
    list.push(song);
    const res = await env.MUSIK.put(INDEX_KEY, JSON.stringify(list), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      onlyIf: etag ? { etagMatches: etag } : new Headers({ 'If-None-Match': '*' }),
    });
    if (res) return 'ok';
    await new Promise(r => setTimeout(r, 50 + Math.random() * 200));
  }
  return 'busy';
}

async function handleUpload(req, env) {
  if (req.headers.get('Origin') !== ALLOWED_ORIGIN) return json(req, { ok: false, error: 'Origin tidak diizinkan' }, 403);
  /* batas per IP (opsional): aktif kalau binding UPLOAD_LIMIT di wrangler.toml ada */
  if (env.UPLOAD_LIMIT) {
    const ip = req.headers.get('CF-Connecting-IP') || 'anon';
    const { success } = await env.UPLOAD_LIMIT.limit({ key: ip });
    if (!success) return json(req, { ok: false, error: 'Terlalu banyak upload, tunggu sebentar' }, 429);
  }
  const len = +req.headers.get('Content-Length') || 0;
  if (len > MAX_BYTES + 64 * 1024) return json(req, { ok: false, error: 'File terlalu besar (maks 15 MB)' }, 413);
  let form;
  try { form = await req.formData(); } catch (e) { return json(req, { ok: false, error: 'Form tidak valid' }, 400); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return json(req, { ok: false, error: 'File MP3 belum dipilih' }, 400);
  if (!/\.mp3$/i.test(file.name || '')) return json(req, { ok: false, error: 'Hanya file .mp3' }, 415);
  if (file.size > MAX_BYTES) return json(req, { ok: false, error: 'File terlalu besar (maks 15 MB)' }, 413);
  if (file.size < 1024) return json(req, { ok: false, error: 'File terlalu kecil / rusak' }, 400);
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!looksLikeMp3(head)) return json(req, { ok: false, error: 'Isi file bukan MP3' }, 415);
  const title = cleanText(form.get('title'), 120);
  const artist = cleanText(form.get('artist'), 120);
  if (!title || !artist) return json(req, { ok: false, error: 'Judul dan artis wajib diisi' }, 400);
  const cur = await readIndex(env);
  if (cur.bad) return json(req, { ok: false, error: 'uploads-index.json rusak, perbaiki dulu di R2' }, 500);
  if (usedBytes(cur.list) + file.size > MAX_TOTAL_BYTES) return json(req, { ok: false, error: 'Penyimpanan upload penuh' }, 507);
  const dur = Math.round(+form.get('duration') || 0);
  const now = Date.now();
  /* akhiran acak: dua upload lagu sama di milidetik yang sama tetap beda key */
  const key = slug(title + ' ' + artist) + '-' + now + '-' + crypto.randomUUID().slice(0, 8) + '.mp3';
  await env.MUSIK.put(key, file.stream(), {
    httpMetadata: { contentType: 'audio/mpeg', cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { title, artist },
  });
  const song = { title, artist, key, size: file.size, uploadedAt: new Date(now).toISOString() };
  if (dur > 0 && dur < 6 * 3600) song.duration = dur;
  const added = await addToIndex(env, song);
  if (added !== 'ok') {
    await env.MUSIK.delete(key);
    if (added === 'bad') return json(req, { ok: false, error: 'uploads-index.json rusak, perbaiki dulu di R2' }, 500);
    if (added === 'full') return json(req, { ok: false, error: 'Penyimpanan upload penuh' }, 507);
    return json(req, { ok: false, error: 'Server sibuk, coba upload lagi' }, 503);
  }
  return json(req, { ok: true, song: Object.assign({ url: new URL('/file/' + key, req.url).href }, song) }, 201);
}

async function handleList(req, env) {
  const { list } = await readIndex(env);
  const base = new URL(req.url).origin;
  const out = list.filter(s => s && KEY_RE.test(s.key || '')).map(s => Object.assign({}, s, { url: base + '/file/' + s.key }));
  return json(req, out, 200, { 'Cache-Control': 'public, max-age=30' });
}

async function handleFile(req, env, key) {
  if (!KEY_RE.test(key)) return new Response('Not found', { status: 404, headers: cors(req) });
  const obj = req.method === 'HEAD' ? await env.MUSIK.head(key) : await env.MUSIK.get(key, { range: req.headers });
  if (!obj) return new Response('Not found', { status: 404, headers: cors(req) });
  const h = cors(req);
  h.set('Content-Type', 'audio/mpeg');
  h.set('Accept-Ranges', 'bytes');
  h.set('Cache-Control', 'public, max-age=31536000, immutable');
  h.set('ETag', obj.httpEtag);
  if (req.method === 'HEAD') { h.set('Content-Length', String(obj.size)); return new Response(null, { headers: h }); }
  if (req.headers.has('Range') && obj.range) {
    let { offset, length, suffix } = obj.range;
    if (suffix !== undefined) { offset = Math.max(0, obj.size - suffix); length = obj.size - offset; }
    else { offset = offset || 0; length = length !== undefined ? length : obj.size - offset; }
    h.set('Content-Range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + obj.size);
    h.set('Content-Length', String(length));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers: h });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    try {
      if (path === '/upload' && req.method === 'POST') return await handleUpload(req, env);
      if ((path === '/list' || path === '/upload-list') && req.method === 'GET') return await handleList(req, env);
      if (path.startsWith('/file/') && (req.method === 'GET' || req.method === 'HEAD')) {
        return await handleFile(req, env, decodeURIComponent(path.slice(6)));
      }
      return json(req, { ok: false, error: 'Tidak ditemukan' }, 404);
    } catch (e) {
      return json(req, { ok: false, error: 'Kesalahan server' }, 500);
    }
  },
};
