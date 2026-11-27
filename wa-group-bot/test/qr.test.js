import assert from 'node:assert/strict';
import { test } from 'node:test';

import { qrScale, renderQr } from '../src/qr.js';

const PAYLOAD = `2@${'A'.repeat(60)},${'B'.repeat(44)}=,${'C'.repeat(44)}=,${'D'.repeat(44)}=,1`;

test('renderQr: half-block chars only, no ANSI, square big modules with a 4-module quiet zone', () => {
  const rows = renderQr(PAYLOAD).split('\n');
  assert.ok(rows.every((r) => /^[█▀▄ ]+$/.test(r)));
  const width = rows[0].length;
  assert.ok(rows.every((r) => r.length === width));
  // 2 x 2 pixels per module, 2 pixels per text line -> width = 2 * modules, lines = modules
  assert.equal(width, rows.length * 2);
  for (const r of rows.slice(0, 4)) assert.equal(r, '█'.repeat(width));
  for (const r of rows) assert.equal(r.slice(0, 8), '█'.repeat(8));
  // top-left finder pattern starts right after the quiet zone: dark row of 7 modules
  assert.equal(rows[4].slice(8, 22), ' '.repeat(14));
});

test('renderQr: scale changes module size', () => {
  const base = renderQr(PAYLOAD, { scaleX: 1, scaleY: 1 }).split('\n');
  const wide = renderQr(PAYLOAD, { scaleX: 3, scaleY: 2 }).split('\n');
  assert.equal(wide[0].length, base[0].length * 3);
  assert.equal(wide.length, base[0].length);
});

test('qrScale accepts 1-4, else default', () => {
  assert.equal(qrScale(undefined), 2);
  assert.equal(qrScale('3'), 3);
  for (const v of ['0', '9', 'x', '']) assert.equal(qrScale(v), 2);
});
