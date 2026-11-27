import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DisconnectReason } from '@whiskeysockets/baileys';

import {
  COMPANION_BROWSER,
  OnDemandPairing,
  clearProvisionalIdentity,
  describeDisconnect,
  describePairingFrame,
  maskNumber,
  normalizePhoneNumber,
  pairingBanner,
  requestAcceptedPairingCode,
} from '../src/pairing.js';

const MIN = 60_000;
const makePairing = (results, extra = {}) => {
  const logs = [];
  const calls = [];
  const clock = { t: 1_000_000 };
  const pairing = new OnDemandPairing({
    request: async (sock, phone) => {
      calls.push(phone);
      const r = results.shift();
      if (r instanceof Error) throw r;
      return r;
    },
    now: () => clock.t,
    log: (m) => logs.push(m),
    ...extra,
  });
  return { pairing, logs, calls, clock };
};

test('companion browser shows as Chrome (Ubuntu) in Linked devices', () => {
  assert.deepEqual([...COMPANION_BROWSER], ['Ubuntu', 'Chrome', '22.04.4']);
  // Baileys: companion_platform_display = `${browser[1]} (${browser[0]})`, companion_platform_id from browser[1]
  assert.equal(`${COMPANION_BROWSER[1]} (${COMPANION_BROWSER[0]})`, 'Chrome (Ubuntu)');
});

test('describeDisconnect names the Baileys reason', () => {
  const err = Object.assign(new Error('QR refs attempts ended'), { output: { statusCode: 408 } });
  assert.equal(describeDisconnect(err, DisconnectReason), 'kode 408 (connectionLost/timedOut): QR refs attempts ended');
  assert.equal(describeDisconnect(undefined, DisconnectReason), 'kode unknown: tanpa pesan');
});

test('clearProvisionalIdentity drops an unconfirmed pairing identity after save/reload', () => {
  // What requestPairingCode() leaves in creds.json before the phone confirms.
  const saved = JSON.stringify({ noiseKey: 'k', registered: false, pairingCode: 'ABCD1234', me: { id: '62881080031261@s.whatsapp.net', name: '~' } });
  const creds = JSON.parse(saved);
  assert.equal(clearProvisionalIdentity(creds), true);
  assert.equal(creds.me, undefined);
  assert.equal(creds.pairingCode, undefined);
  assert.equal(creds.registered, false);
  assert.equal(creds.noiseKey, 'k');
  const reloaded = JSON.parse(JSON.stringify(creds));
  assert.equal(clearProvisionalIdentity(reloaded), false);
});

test('clearProvisionalIdentity keeps confirmed QR and pairing-code sessions', () => {
  const qr = { me: { id: '62881080031261:5@s.whatsapp.net' }, account: { details: 'x' }, registered: false };
  const code = { me: { id: '62881080031261:6@s.whatsapp.net' }, account: { details: 'y' }, registered: true, pairingCode: 'ABCD1234' };
  const fresh = { registered: false };
  for (const c of [qr, code, fresh]) {
    const before = JSON.stringify(c);
    assert.equal(clearProvisionalIdentity(c), false);
    assert.equal(JSON.stringify(c), before);
  }
});

test('normalizePhoneNumber gives digits with country code', () => {
  assert.equal(normalizePhoneNumber('0881-0800-31261'), '62881080031261');
  assert.equal(normalizePhoneNumber('+62 881 0800 31261'), '62881080031261');
  assert.equal(normalizePhoneNumber('x'), '');
});

test('on-demand code: requested for the typed number, printed with banner, number + socket age logged', async () => {
  const { pairing, logs, calls, clock } = makePairing(['ABCD1234']);
  assert.equal(await pairing.requestCode({}, '62881080031261', { startedAt: clock.t - 1_500 }), 'ABCD1234');
  assert.deepEqual(calls, ['62881080031261']);
  assert.ok(logs.some((l) => l.includes('KODE PAIRING: ABCD-1234')));
  assert.ok(logs.some((l) => l.includes('requestPairingCode(6288******1261) kode #1, umur socket 1.5 detik')));
  assert.ok(pairingBanner('ABCD1234', { attempt: 1 }).includes('Tautkan dengan nomor telepon'));
});

test('on-demand code: no schedule, but at least 2 minutes between requests', async () => {
  const { pairing, logs, calls, clock } = makePairing(['AAAA1111', 'BBBB2222']);
  await pairing.requestCode({}, '62881080031261');
  clock.t += 90_000;
  assert.equal(pairing.msUntilAllowed(), 30_000);
  assert.equal(await pairing.requestCode({}, '62881080031261'), null);
  assert.ok(logs.some((l) => /tunggu 30 detik lagi/.test(l)));
  clock.t += 30_000;
  assert.equal(await pairing.requestCode({}, '62881080031261'), 'BBBB2222');
  assert.equal(calls.length, 2);
  clock.t += 2 * MIN;
  assert.equal(pairing.msUntilAllowed(), 0);
});

test('on-demand code: server rejection / rate-limit logs INDIKASI RATE-LIMIT and shows no code', async () => {
  const { pairing, logs } = makePairing([Object.assign(new Error('rate-overlimit'), { data: 429 })]);
  assert.equal(await pairing.requestCode({}, '62881080031261'), null);
  assert.ok(logs.some((l) => /\[diag\] INDIKASI RATE-LIMIT: server membatasi permintaan kode #1 \(error 429 rate-overlimit\)/.test(l)));
  assert.ok(!logs.some((l) => l.includes('KODE PAIRING:')));
});

test('on-demand code: empty number requests nothing; number is not kept or logged in full', async () => {
  const { pairing, logs, calls } = makePairing(['AAAA1111']);
  assert.equal(await pairing.requestCode({}, ''), null);
  assert.equal(calls.length, 0);
  assert.ok(logs.some((l) => l.includes('nomor kosong')));
  await pairing.requestCode({}, '62812345678901');
  assert.ok(!logs.some((l) => l.includes('62812345678901')));
  assert.ok(!JSON.stringify(pairing).includes('62812345678901'));
  assert.equal(maskNumber('62812345678901'), '6281******8901');
});

test('requestAcceptedPairingCode returns the code only after WhatsApp accepts companion_hello', async () => {
  const sent = [];
  const mk = (reply) => ({
    authState: { creds: { noiseKey: { public: Buffer.alloc(32, 1) }, pairingEphemeralKeyPair: { public: Buffer.alloc(32, 2) } } },
    ev: { emit() {} },
    generateMessageTag: () => 'tag-1',
    async query(node) {
      sent.push(node);
      if (reply instanceof Error) throw reply;
      return reply(node);
    },
  });
  const ok = mk((node) => ({ tag: 'iq', attrs: { id: node.attrs.id, type: 'result' }, content: [{ tag: 'link_code_companion_reg', attrs: {} }] }));
  const code = await requestAcceptedPairingCode(ok, '62881080031261');
  assert.match(code, /^[0-9A-Z]{8}$/);
  const reg = sent[0].content[0];
  assert.equal(reg.attrs.jid, '62881080031261@s.whatsapp.net');
  assert.equal(reg.content.find((c) => c.tag === 'companion_platform_display').content, 'Chrome (Ubuntu)');
  await assert.rejects(requestAcceptedPairingCode(mk(Object.assign(new Error('bad-request'), { data: 400 })), '62881080031261'));
  await assert.rejects(requestAcceptedPairingCode(mk(() => ({ tag: 'iq', attrs: { type: 'result' } })), '62881080031261'));
});

test('describePairingFrame flags rate-limit errors and ignores other frames', () => {
  const limited = { tag: 'iq', attrs: { type: 'error', id: '43' }, content: [{ tag: 'error', attrs: { code: '429', text: 'rate-overlimit' } }] };
  assert.equal(describePairingFrame(limited), 'INDIKASI RATE-LIMIT: server menolak iq id=43: error code=429 text=rate-overlimit');
  assert.equal(describePairingFrame({ tag: 'message', attrs: {} }), null);
});
