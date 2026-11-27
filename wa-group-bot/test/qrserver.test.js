import assert from 'node:assert/strict';
import { test } from 'node:test';

import { qrPng } from '../src/qr.js';
import { createQrHandler, newQrToken } from '../src/qrserver.js';

const call = (handler, url, method = 'GET') => {
  const res = {
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(body) { this.body = body; return this; },
  };
  handler({ url, method }, res);
  return res;
};

test('qrPng: valid square grayscale PNG with quiet zone and scale', () => {
  const png = qrPng('hello', { scale: 10, margin: 4 });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  const w = png.readUInt32BE(16);
  assert.equal(w, png.readUInt32BE(20));
  assert.equal(w, (21 + 8) * 10); // version-1 QR = 21 modules
  assert.equal(png[24], 8);
  assert.equal(png[25], 0);
});

test('QR server: page and PNG only with the right token, no caching', () => {
  const token = newQrToken();
  assert.match(token, /^[0-9a-f]{32}$/);
  const png = Buffer.from('png');
  const handler = createQrHandler({ token, getPng: () => png });
  const pageRes = call(handler, `/${token}`);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.body, new RegExp(`/${token}/qr\\.png`));
  assert.match(pageRes.body, /http-equiv="refresh" content="20"/);
  const img = call(handler, `/${token}/qr.png?t=1`);
  assert.equal(img.status, 200);
  assert.equal(img.headers['Content-Type'], 'image/png');
  assert.equal(img.headers['Cache-Control'], 'no-store');
  assert.equal(img.body, png);
  for (const url of ['/', '/qr.png', `/${'0'.repeat(32)}/qr.png`, `/${token}x`, `/${token}/other`, `/${token}/qr.png/x`]) {
    assert.equal(call(handler, url).status, 404, url);
  }
  assert.equal(call(handler, `/${token}`, 'POST').status, 404);
  assert.equal(call(handler, 'http://[bad').status, 404);
});

test('QR server: no QR (linked / reconnecting) -> no image', () => {
  const token = newQrToken();
  const handler = createQrHandler({ token, getPng: () => null });
  assert.equal(call(handler, `/${token}/qr.png`).status, 404);
  const pageRes = call(handler, `/${token}`);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.body, /Belum ada QR/);
});
