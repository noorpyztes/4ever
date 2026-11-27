import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker, { normalizeNumber } from '../src/pair-worker.js';
import { WebPairPoller } from '../src/pairweb.js';

const ORIGIN = 'https://4ever.ai.id';
const BASE = 'https://live.netplix.my.id/wa-pair';

function makeEnv(extra = {}) {
  const store = new Map();
  return {
    store,
    PAIR_KEY: 'kunci-rahasia',
    BOT_SECRET: 'bot-secret',
    PAIR_KV: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
    },
    ...extra,
  };
}

const call = async (env, path, { method = 'GET', body, auth } = {}) => {
  const headers = { Origin: ORIGIN };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const res = await worker.fetch(new Request(BASE + path, { method, headers, body: body && JSON.stringify(body) }), env);
  return { status: res.status, body: await res.json(), res };
};
const botOnline = (env) => call(env, '/bot/next', { auth: env.BOT_SECRET });

test('normalizeNumber: 0812/+62 formats, rejects junk', () => {
  assert.equal(normalizeNumber('0812-3456-7890'), '6281234567890');
  assert.equal(normalizeNumber('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizeNumber('123'), '');
  assert.equal(normalizeNumber(null), '');
});

test('worker: full flow page -> bot -> page, number removed once taken', async () => {
  const env = makeEnv();
  await botOnline(env);
  const r = await call(env, '/request', { method: 'POST', body: { number: '0812 3456 7890', key: 'kunci-rahasia' } });
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.match(r.body.id, /^[a-f0-9]{32}$/);
  const { id } = r.body;
  assert.equal((await call(env, `/status?id=${id}`)).body.status, 'pending');

  const next = await botOnline(env);
  assert.deepEqual(next.body, { id, number: '6281234567890' });
  assert.ok(![...env.store.values()].some((v) => v.includes('6281234567890')), 'number must not stay in KV');
  assert.equal((await call(env, `/status?id=${id}`)).body.status, 'working');
  assert.deepEqual((await botOnline(env)).body, {}, 'request handed out only once');

  const posted = await call(env, '/bot/result', { method: 'POST', auth: env.BOT_SECRET, body: { id, status: 'code', code: 'abcd1234', expiresIn: 150 } });
  assert.equal(posted.status, 200);
  const st = (await call(env, `/status?id=${id}`)).body;
  assert.equal(st.status, 'code');
  assert.equal(st.code, 'ABCD-1234');
  assert.ok(st.expiresAt > Date.now() + 140_000);
  assert.equal(env.store.has('req'), false, 'pending slot freed');

  await call(env, '/bot/result', { method: 'POST', auth: env.BOT_SECRET, body: { id, status: 'linked' } });
  assert.equal((await call(env, `/status?id=${id}`)).body.status, 'linked');
});

test('worker: access key, number, bot-online, single pending and 2-minute gap enforced', async () => {
  assert.equal((await call(makeEnv({ PAIR_KEY: '' }), '/request', { method: 'POST', body: { number: '6281234567890', key: '' } })).status, 503);
  const env = makeEnv();
  const req = (number, key = 'kunci-rahasia') => call(env, '/request', { method: 'POST', body: { number, key } });
  assert.equal((await req('6281234567890', 'salah')).status, 403);
  assert.equal((await req('12')).status, 400);
  assert.equal((await req('6281234567890')).status, 409, 'bot offline');
  await botOnline(env);
  assert.equal((await req('6281234567890')).status, 200);
  const busy = await req('6289999999999');
  assert.equal(busy.status, 409, 'one pending at a time');
  env.store.delete('req');
  const gap = await req('6289999999999');
  assert.equal(gap.status, 429);
  assert.ok(gap.body.retryAfter > 100 && gap.body.retryAfter <= 120);
  env.store.delete('last');
  assert.equal((await req('6281234567890')).status, 429, 'same number again within 5 minutes');
  assert.equal((await req('6289999999999')).status, 200);
});

test('worker: bot endpoints need the bot secret; bad results rejected', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/bot/next')).status, 401);
  assert.equal((await call(env, '/bot/next', { auth: 'kunci-rahasia' })).status, 401);
  assert.equal((await call(env, '/bot/result', { method: 'POST', body: { id: 'a'.repeat(32), status: 'code', code: 'ABCD1234' } })).status, 401);
  const post = (body) => call(env, '/bot/result', { method: 'POST', auth: env.BOT_SECRET, body });
  assert.equal((await post({ id: 'x', status: 'code', code: 'ABCD1234' })).status, 400);
  assert.equal((await post({ id: 'a'.repeat(32), status: 'hacked' })).status, 400);
  assert.equal((await post({ id: 'a'.repeat(32), status: 'code', code: '<script>' })).status, 400);
  assert.equal((await call(env, '/status?id=nope')).status, 400);
  assert.equal((await call(env, `/status?id=${'b'.repeat(32)}`)).body.status, 'unknown');
  assert.equal((await call(env, '/lainnya')).status, 404);
  const opt = await worker.fetch(new Request(`${BASE}/request`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(opt.headers.get('Access-Control-Allow-Origin'), null);
});

test('WebPairPoller: polls only while waiting, hands over requests, reports results with the secret', async () => {
  const calls = [];
  let waiting = false;
  let next = {};
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => (url.endsWith('/bot/next') ? next : { ok: true }) };
  };
  const got = [];
  const poller = new WebPairPoller({ url: `${BASE}/`, secret: 's3cret', isWaiting: () => waiting, onRequest: async (r) => got.push(r), fetchFn });
  await poller.tick();
  assert.equal(calls.length, 0, 'no polling once linked / not waiting');
  waiting = true;
  await poller.tick();
  assert.equal(calls[0].url, `${BASE}/bot/next`);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer s3cret');
  assert.equal(got.length, 0);
  next = { id: 'a'.repeat(32), number: '6281234567890' };
  await poller.tick();
  assert.deepEqual(got, [next]);
  assert.equal(await poller.report(next.id, { status: 'code', code: 'ABCD1234', expiresIn: 150 }), true);
  const last = calls.at(-1);
  assert.equal(last.url, `${BASE}/bot/result`);
  assert.equal(last.opts.method, 'POST');
  assert.deepEqual(JSON.parse(last.opts.body), { id: next.id, status: 'code', code: 'ABCD1234', expiresIn: 150 });
});

test('WebPairPoller: Worker errors are logged once, not per poll', async () => {
  const logs = [];
  const poller = new WebPairPoller({ url: BASE, secret: 's', isWaiting: () => true, onRequest: async () => {}, log: (m) => logs.push(m), fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
  await poller.tick();
  await poller.tick();
  assert.equal(logs.length, 1);
  assert.match(logs[0], /ECONNREFUSED/);
  assert.equal(await poller.report('a'.repeat(32), { status: 'expired' }), false);
});

test('worker: per-IP limiters guard key guessing and status polling', async () => {
  const deny = { limit: async ({ key }) => ({ success: key !== '1.2.3.4' }) };
  const env = makeEnv({ PAIR_LIMIT: deny, STATUS_LIMIT: deny });
  const req = (ip) => worker.fetch(new Request(`${BASE}/request`, { method: 'POST', headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip }, body: JSON.stringify({ number: '6281234567890', key: 'salah' }) }), env);
  assert.equal((await req('1.2.3.4')).status, 429);
  assert.equal((await req('5.6.7.8')).status, 403);
  const st = await worker.fetch(new Request(`${BASE}/status?id=${'c'.repeat(32)}`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4' } }), env);
  assert.equal(st.status, 429);
  let charged = 0;
  const counting = makeEnv({ PAIR_LIMIT: { limit: async () => { charged += 1; return { success: true }; } }, STATUS_LIMIT: { limit: async () => { charged += 1; return { success: true }; } } });
  for (const origin of ['https://evil.example', null]) {
    const headers = origin ? { Origin: origin } : {};
    assert.equal((await worker.fetch(new Request(`${BASE}/status?id=${'c'.repeat(32)}`, { headers }), counting)).status, 403);
    assert.equal((await worker.fetch(new Request(`${BASE}/request`, { method: 'POST', headers, body: '{}' }), counting)).status, 403);
  }
  assert.equal(charged, 0, 'cross-site requests must not use the visitor IP quota');
});

test('worker: bot declining before trying WhatsApp releases the Worker cooldowns', async () => {
  const env = makeEnv();
  await botOnline(env);
  const req = (number) => call(env, '/request', { method: 'POST', body: { number, key: 'kunci-rahasia' } });
  const { id } = (await req('6281234567890')).body;
  await botOnline(env);
  await call(env, '/bot/result', { method: 'POST', auth: env.BOT_SECRET, body: { id, status: 'error', message: 'Tunggu 3 detik lagi', attempted: false } });
  assert.equal((await call(env, `/status?id=${id}`)).body.message, 'Tunggu 3 detik lagi');
  assert.equal((await req('6281234567890')).status, 200, 'same number can retry right away');

  const env2 = makeEnv();
  await botOnline(env2);
  const id2 = (await call(env2, '/request', { method: 'POST', body: { number: '6281234567890', key: 'kunci-rahasia' } })).body.id;
  await botOnline(env2);
  await call(env2, '/bot/result', { method: 'POST', auth: env2.BOT_SECRET, body: { id: id2, status: 'error', message: 'ditolak WhatsApp' } });
  assert.equal((await call(env2, '/request', { method: 'POST', body: { number: '6289999999999', key: 'kunci-rahasia' } })).status, 429, 'a real attempt keeps the 2-minute gap');
});
