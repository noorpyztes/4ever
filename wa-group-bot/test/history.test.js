// Riwayat chat (#30): 50 pesan per chat, excludeId untuk pesan yang sedang diproses.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatHistory } from '../src/history.js';

test('history: cap 50 pesan per chat, pesan lama terbuang', () => {
  const h = new ChatHistory();
  for (let i = 1; i <= 55; i += 1) h.add('chat1', { sender: 'Agung', text: `pesan ${i}` });
  const lines = h.lines('chat1');
  assert.equal(lines.length, 50);
  assert.equal(lines[0], 'Agung: pesan 6');
  assert.equal(lines[49], 'Agung: pesan 55');
  // Chat lain tidak terpengaruh.
  h.add('chat2', { sender: 'Budi', text: 'halo' });
  assert.equal(h.lines('chat2').length, 1);
  assert.equal(h.lines('chat1').length, 50);
});

test('history: excludeId membuang pesan yang sedang diproses; add mengembalikan id', () => {
  const h = new ChatHistory();
  const id1 = h.add('chat1', { sender: 'Agung', text: 'halo' });
  const id2 = h.add('chat1', { sender: 'Jirayut', text: 'hai juga' });
  assert.equal(typeof id1, 'number');
  assert.notEqual(id1, id2);
  assert.deepEqual(h.lines('chat1'), ['Agung: halo', 'Jirayut: hai juga']);
  assert.deepEqual(h.lines('chat1', { excludeId: id2 }), ['Agung: halo']);
  assert.equal(h.count('chat1', { excludeId: id2 }), 1);
  assert.deepEqual(h.lines('chat-lain'), []);
  // Teks kosong tidak dicatat.
  assert.equal(h.add('chat1', { sender: 'Agung', text: '   ' }), null);
  assert.equal(h.count('chat1'), 2);
});
