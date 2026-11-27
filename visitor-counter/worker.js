// visitor-counter — hitung pengunjung unik 4ever.ai.id (1 IP = 1 pengunjung).
// Yang disimpan hanya HASH SHA-256 dari (IP_SALT + IP), tidak pernah IP mentah.
//
// Penanda (hash) dan angka disimpan di SATU Durable Object (VisitorCounter).
// Penanda + kenaikan angka ditulis dalam satu put atomik, dan objeknya
// single-threaded, jadi tidak ada hitungan yang hilang atau dobel.
//
// Binding / env:
//   COUNTER         Durable Object namespace (class VisitorCounter)
//   IP_SALT         secret (string acak panjang)
//   ALLOWED_ORIGINS var, dipisah koma (default: https://4ever.ai.id,https://www.4ever.ai.id)
//
// Endpoint:
//   POST /hit    catat kunjungan (kalau bukan bot) → { total, today }
//   GET  /stats  angka saja (cache 30 detik)       → { total, today }

const BOT_UA = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora link|whatsapp|telegram|discord|preview|headless|phantom|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|curl|wget|python|httpclient|okhttp|java\/|go-http|axios|node-fetch|postman/i;
const STATS_TTL = 30;

function wibDate(now = Date.now()) {
  return new Date(now + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function cors(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://4ever.ai.id,https://www.4ever.ai.id').split(',').map(s => s.trim());
  const ok = allowed.includes(origin);
  return {
    ok,
    headers: {
      'Access-Control-Allow-Origin': ok ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    },
  };
}

export class VisitorCounter {
  constructor(ctx) {
    this.s = ctx.storage;
    this.queue = Promise.resolve();
  }

  async fetch(request) {
    const q = new URL(request.url).searchParams;
    const day = q.get('day'), id = q.get('id');
    if (id) {
      // satu per satu: baca-tambah-tulis tidak pernah saling tumpang
      const run = this.queue.then(() => this.hit(id, day));
      this.queue = run.catch(() => {});
      await run;
    }
    const got = await this.s.get(['total', 'today:' + day]);
    return new Response(JSON.stringify({ total: got.get('total') || 0, today: got.get('today:' + day) || 0 }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async hit(id, day) {
    const s = this.s;
    const dk = 'd:' + day + ':' + id;
    const got = await s.get(['ip:' + id, dk, 'total', 'today:' + day, 'cur_day']);
    const w = {};
    if (!got.get('ip:' + id)) { w['ip:' + id] = 1; w.total = (got.get('total') || 0) + 1; }
    if (!got.get(dk)) { w[dk] = 1; w['today:' + day] = (got.get('today:' + day) || 0) + 1; }
    if (Object.keys(w).length) await s.put(w); // atomik: penanda + angka sekaligus

    // tanggal hanya maju; hit terlambat dari kemarin tetap masuk ke bucket kemarin
    const cur = got.get('cur_day');
    if (!cur || day > cur) {
      await s.put('cur_day', day);
      await this.purge(prevDay(day));
    }
  }

  // hapus penanda harian & angka harian yang lebih tua dari `keep` (kemarin)
  async purge(keep) {
    const s = this.s;
    for (const prefix of ['d:', 'today:']) {
      let start = prefix, m;
      do {
        m = await s.list({ start, end: prefix + keep, limit: 128 });
        if (m.size) await s.delete([...m.keys()]);
      } while (m.size === 128);
    }
  }
}

function prevDay(day) {
  return new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
}

function counter(env) {
  return env.COUNTER.get(env.COUNTER.idFromName('4ever.ai.id'));
}

async function ask(env, params) {
  const r = await counter(env).fetch('https://counter/?' + new URLSearchParams(params));
  return r.json();
}

async function stats(env) {
  const day = wibDate();
  const cache = typeof caches !== 'undefined' && caches.default;
  const key = 'https://visitor-counter.cache/stats?day=' + day;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit.json();
  }
  const body = await ask(env, { day });
  if (cache) {
    await cache.put(key, new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + STATS_TTL },
    }));
  }
  return body;
}

async function hit(request, env) {
  const ua = request.headers.get('User-Agent') || '';
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!ip || !ua || BOT_UA.test(ua) || !env.IP_SALT) return stats(env);
  const id = await sha256(env.IP_SALT + '|' + ip);
  return ask(env, { day: wibDate(), id });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const c = cors(request.headers.get('Origin') || '', env);
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status,
      headers: { ...c.headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: c.headers });

    try {
      if (url.pathname === '/stats' && request.method === 'GET') return json(await stats(env));
      if (url.pathname === '/hit' && request.method === 'POST') {
        if (!c.ok) return json({ error: 'origin' }, 403);
        return json(await hit(request, env));
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'unavailable' }, 503);
    }
  },
};
