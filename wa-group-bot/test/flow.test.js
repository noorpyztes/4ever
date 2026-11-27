// Flow kenalan (fitur 5): nama -> kota -> hobi, simpan sebagai fakta, tahan jawaban ngaco.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isFlowCancel, isFlowStart, FlowManager } from '../src/flow.js';

test('flow: trigger mulai + batal', () => {
  assert.equal(isFlowStart('kenalan yuk'), true);
  assert.equal(isFlowStart('isi data diri'), true);
  assert.equal(isFlowStart('kenalan'), true); // 'kenalan' saja juga mulai flow
  assert.equal(isFlowCancel('batal'), true);
  assert.equal(isFlowCancel('cancel'), true);
  assert.equal(isFlowCancel('batalin'), true);
});

test('flow: kenalan lengkap nama -> kota -> hobi, lalu simpan via onSave', () => {
  const flows = new FlowManager();
  const saved = [];
  const start = flows.start('g1');
  assert.equal(start.ok, true);
  assert.match(start.reply, /nama/i);
  assert.equal(flows.hasActive('g1'), true);
  const step1 = flows.handle('g1', 'Budi', {});
  assert.match(step1.reply, /kota/i);
  const step2 = flows.handle('g1', 'Tegal', {});
  assert.match(step2.reply, /hobi/i);
  const done = flows.handle('g1', 'mancing', { onSave: (data) => saved.push(data) });
  assert.equal(done.done, true);
  assert.match(done.reply, /Budi/);
  assert.match(done.reply, /Tegal/);
  assert.match(done.reply, /mancing/);
  assert.deepEqual(saved, [{ nama: 'Budi', kota: 'Tegal', hobi: 'mancing' }]);
  assert.equal(flows.hasActive('g1'), false);
  // Setelah selesai, jawaban biasa bukan flow lagi.
  assert.equal(flows.handle('g1', 'halo', {}).ok, false);
});

test('flow: jawaban terlalu pendek ditanya ulang (gaul, jangan crash); batal di tengah jalan', () => {
  const flows = new FlowManager();
  flows.start('g1');
  const retry = flows.handle('g1', 'x', {});
  assert.equal(retry.ok, true);
  assert.equal(flows.hasActive('g1'), true);
  assert.match(retry.reply, /nama/i); // pertanyaan diulang
  const retryEmpty = flows.handle('g1', '   ', {});
  assert.equal(retryEmpty.ok, true);
  assert.equal(flows.hasActive('g1'), true);
  const cancelled = flows.cancel('g1');
  assert.match(cancelled.reply, /batal/i);
  assert.equal(flows.hasActive('g1'), false);
  // Jawaban di luar urutan (panjang, tapi tetap satu jawaban per langkah) tidak crash.
  flows.start('g2');
  const r = flows.handle('g2', 'nama gw Budi dari Tegal hobi mancing', {});
  assert.equal(r.ok, true);
  assert.equal(flows.hasActive('g2'), true);
});
