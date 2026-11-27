// Kuis grup (#35): satu kuis aktif per chat, jawaban benar +10 poin, skor di JSON.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isQuizScore, isQuizStart, isQuizStop, QuizManager } from '../src/quiz.js';

const BANK = [
  { q: 'Ibukota Indonesia?', a: ['jakarta'] },
  { q: '2+2?', a: ['4'] },
];
const quiz = () => new QuizManager({ bank: BANK, random: () => 0 }); // selalu soal pertama

test('quiz: trigger mulai/stop/skor', () => {
  assert.equal(isQuizStart('kuis dong'), true);
  assert.equal(isQuizStart('mulai kuis'), true);
  assert.equal(isQuizStart('halo'), false);
  assert.equal(isQuizStop('stop kuis'), true);
  assert.equal(isQuizScore('skor kuis'), true);
  assert.equal(isQuizScore('liat skor'), false); // harus diawali 'skor'
  assert.equal(isQuizScore('skor'), true);
  assert.equal(isQuizScore('skor dong'), true);
  assert.equal(isQuizScore('skor persib'), false); // skor bola, bukan skor kuis
  assert.equal(isQuizScore('skor bola'), false);
  assert.equal(isQuizScore('score persib'), false);
});

test('quiz: jawaban benar +10 poin, salah diam, satu jawaban per orang per soal', () => {
  const q = quiz();
  const started = q.start('g1');
  assert.equal(started.ok, true);
  assert.equal(started.question, 'Ibukota Indonesia?');
  assert.equal(q.start('g1').ok, false); // sudah ada kuis aktif
  const wrong = q.answer('g1', '6281', 'bandung');
  assert.deepEqual(wrong, { ok: true, correct: false, points: 0 });
  const right = q.answer('g1', '6281', 'Jakarta');
  assert.equal(right.correct, true);
  assert.equal(right.points, 10);
  assert.equal(right.total, 10);
  // Jawab lagi setelah benar: sudah dijawab (tidak dobel poin).
  const again = q.answer('g1', '6281', 'jakarta');
  assert.equal(again.alreadyAnswered, true);
  const other = q.answer('g1', '6282', 'jakarta');
  assert.equal(other.correct, true);
  assert.equal(other.total, 10);
  // Skor urut tertinggi dulu.
  assert.match(q.scoreText('g1'), /6281 — 10 poin/);
  assert.match(q.scoreText('g1'), /6282 — 10 poin/);
});

test('quiz: stop + reset skor + skor kosong', () => {
  const q = quiz();
  assert.equal(q.scoreText('g1'), null);
  q.start('g1');
  q.answer('g1', '6281', 'jakarta');
  assert.equal(q.isActive('g1'), true);
  assert.equal(q.stop('g1'), true);
  assert.equal(q.isActive('g1'), false);
  assert.equal(q.stop('g1'), false);
  assert.match(q.scoreText('g1'), /6281 — 10 poin/);
  q.clearScores('g1');
  assert.equal(q.scoreText('g1'), null);
  // Chat lain tidak tercampur.
  q.start('g2');
  assert.equal(q.isActive('g1'), false);
  assert.equal(q.isActive('g2'), true);
});
