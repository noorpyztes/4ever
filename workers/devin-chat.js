// ============================================================
// Worker: devin-chat — jembatan Chat Grup 4ever (chat-grup.html)
//   GET  /messages  -> isi chat + status session Devin
//   POST /send      -> kirim pesan Afis ke session Devin
//                      (session yang tidur otomatis dibangunkan)
// Secret (wajib, diisi di Cloudflare, TIDAK di halaman):
//   DEVIN_API_KEY     token service user / personal access token Devin (API v3)
//   DEVIN_ORG_ID      id organisasi Devin (org-...)
//   DEVIN_SESSION_ID  id session khusus chat (devin-...)
// Variabel opsional:
//   CHAT_PASS         kata sandi chat; kosong/tidak diset = chat terbuka tanpa sandi
//                     (chat-grup.html tidak mengirim sandi; kalau diset, klien wajib kirim header X-Chat-Pass)
//   ALLOWED_ORIGIN    default "https://4ever.ai.id"
// ============================================================
const TAG = '[Chat Grup 4ever] ';
const SENDER = 'Afis';
const MAX_LEN = 2000;
const MAX_FAILS = 5, FAIL_WINDOW = 10 * 60 * 1000;
const fails = new Map();
const MAX_SENDS = 10, SEND_WINDOW = 60 * 1000;
const sends = new Map();

const sameText = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

const decodePass = v => { try { return decodeURIComponent(v); } catch (e) { return null; } };

const sender = m => {
  if (m.source === 'devin') return { from: 'Devin', text: m.message };
  const t = m.message || '';
  if (t.startsWith(TAG + SENDER + ': ')) return { from: SENDER, text: t.slice((TAG + SENDER + ': ').length) };
  return { from: 'Jirayut', text: t };
};

const statusOf = s => {
  if (!s) return null;
  if (s.status === 'suspended') return 'sleeping';
  if (s.status === 'resuming' || s.status === 'new' || s.status === 'claimed') return 'working';
  if (s.status === 'exit') return 'finished';
  if (s.status === 'error') return 'error';
  if (s.status_detail === 'working') return 'working';
  if (s.status_detail === 'finished') return 'finished';
  return 'blocked';
};

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || 'https://4ever.ai.id').split(',').map(s => s.trim());
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Chat-Pass',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
    const json = (body, status = 200) => Response.json(body, { status, headers: cors });
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    if (!env.DEVIN_API_KEY || !env.DEVIN_ORG_ID || !env.DEVIN_SESSION_ID) {
      return json({ error: 'Worker belum lengkap: isi DEVIN_API_KEY, DEVIN_ORG_ID, DEVIN_SESSION_ID' }, 500);
    }

    if (env.CHAT_PASS) {
      // batas tebak sandi per IP (per isolate Worker; tambah aturan Rate Limiting Cloudflare untuk proteksi penuh)
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const now = Date.now();
      const f = fails.get(ip);
      if (f && now - f.t > FAIL_WINDOW) fails.delete(ip);
      if (f && f.n >= MAX_FAILS && now - f.t <= FAIL_WINDOW) return json({ error: 'terlalu banyak percobaan, coba lagi 10 menit lagi' }, 429);
      const given = request.headers.get('X-Chat-Pass');
      // tanpa header = bukan tebakan sandi (mis. halaman tanpa sandi yang masih polling), jadi tidak dihitung
      if (given === null) return json({ error: 'kata sandi diperlukan' }, 401);
      if (!sameText(decodePass(given), env.CHAT_PASS)) {
        const cur = fails.get(ip) || { n: 0, t: now };
        fails.set(ip, { n: cur.n + 1, t: cur.t });
        if (fails.size > 5000) fails.clear();
        return json({ error: 'kata sandi salah' }, 401);
      }
      fails.delete(ip);
    }

    const url = new URL(request.url);
    const auth = { 'Authorization': 'Bearer ' + env.DEVIN_API_KEY };
    const base = 'https://api.devin.ai/v3/organizations/' + encodeURIComponent(env.DEVIN_ORG_ID) +
      '/sessions/' + encodeURIComponent(env.DEVIN_SESSION_ID);

    if (request.method === 'GET' && url.pathname === '/messages') {
      // lanjut dari kursor terakhir milik halaman, jadi riwayat panjang tetap sampai ke pesan terbaru
      const start = (url.searchParams.get('after') || '').slice(0, 500) || null;
      const [sr, page] = await Promise.all([
        fetch(base, { headers: auth }),
        (async () => {
          const all = [];
          let after = start, more = false;
          for (let n = 0; n < 10; n++) {
            const q = new URL(base + '/messages'); q.searchParams.set('first', '100');
            if (after) q.searchParams.set('after', after);
            const r = await fetch(q, { headers: auth });
            if (!r.ok) throw new Error('Devin API ' + r.status);
            const j = await r.json();
            all.push(...(j.items || []));
            if (!j.has_next_page || !j.end_cursor) { if (j.end_cursor) after = j.end_cursor; more = false; break; }
            after = j.end_cursor; more = true;
          }
          return { all, cursor: after, more };
        })().catch(e => e),
      ]);
      if (page instanceof Error) return json({ error: page.message }, 502);
      const s = sr.ok ? await sr.json().catch(() => null) : null;
      const messages = page.all.map(m => ({ id: m.event_id, ts: new Date(m.created_at * (m.created_at < 1e12 ? 1000 : 1)).toISOString(), ...sender(m) }));
      return json({ status: statusOf(s), messages, cursor: page.cursor, more: page.more });
    }

    if (request.method === 'POST' && url.pathname === '/send') {
      // batas kirim per IP (per isolate Worker; tambah aturan Rate Limiting Cloudflare untuk proteksi penuh)
      const sip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const t = Date.now();
      const q = (sends.get(sip) || []).filter(x => t - x < SEND_WINDOW);
      if (q.length >= MAX_SENDS) return json({ error: 'terlalu banyak pesan, coba lagi sebentar' }, 429);
      q.push(t);
      if (sends.size > 5000) sends.clear();
      sends.set(sip, q);
      const b = await request.json().catch(() => ({}));
      const text = String(b.text || '').trim();
      if (!text) return json({ error: 'pesan kosong' }, 400);
      if (text.length > MAX_LEN) return json({ error: 'pesan maksimal ' + MAX_LEN + ' karakter' }, 400);
      const r = await fetch(base + '/messages', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: TAG + SENDER + ': ' + text }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        return json({ error: 'Devin API ' + r.status + (e.detail ? ': ' + e.detail : '') }, 502);
      }
      return json({ ok: true });
    }

    return json({ error: 'tidak ditemukan' }, 404);
  },
};
