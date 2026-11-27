// RAG lokal kecil (#6 galian): harga Token Muse AI + info bot, pencocokan kata (tanpa embedding).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { searchKnowledge } from '../src/knowledge.js';

test('knowledge: pertanyaan harga token dijawab dari data (bukan ingatan model)', () => {
  const r = searchKnowledge('berapa harga token muse ai 5b?');
  assert.ok(r, 'harus ada jawaban');
  assert.match(r.answer, /Rp18\.500/);
  assert.match(r.answer, /5B/);
  const r1 = searchKnowledge('token 1b berapa');
  assert.match(r1.answer, /Rp4\.000/);
  const r31 = searchKnowledge('harga token 31b');
  assert.match(r31.answer, /Rp80\.000/);
});

test('knowledge: info bot + cara beli dijawab dari data', () => {
  const r = searchKnowledge('siapa yang buat bot ini?');
  assert.ok(r);
  assert.match(r.answer, /Afis|jirayut/i);
  const buy = searchKnowledge('gimana cara beli token muse ai');
  assert.ok(buy);
  assert.match(buy.answer, /wa\.me\/6283895952782/);
});

test('knowledge: pertanyaan lemah / di luar basis -> null (jangan karang jawaban)', () => {
  assert.equal(searchKnowledge('lagu apa yang enak didengerin?'), null);
  assert.equal(searchKnowledge('halo'), null);
  assert.equal(searchKnowledge(''), null);
  assert.equal(searchKnowledge('cuaca hari ini gimana'), null);
});
